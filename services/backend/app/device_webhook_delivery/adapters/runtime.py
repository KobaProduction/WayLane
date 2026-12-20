"""Signed, durable, best-effort-first device event delivery.

Record events in the *same transaction* as HWID modifications. Request handling
does not wait for arbitrary third-party callbacks. Undelivered events persist
until the configured scheduler role retries due events. One-shot manual
recovery stays available to operators without running monitoring here.
"""
import asyncio
import hashlib
import hmac
import json
import logging
from datetime import UTC, datetime
from uuid import UUID, uuid4

import httpx
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import GetDB
from app.device_webhook_delivery import application
from app.device_webhook_delivery.adapters import DeliveryLogs, SqlDeviceEventEnqueue, SqlWebhookStore, due_event_filter
from app.device_webhook_delivery.domain import (
    MAX_ATTEMPTS,
    RETRY_BASE_SECONDS,
    RETRY_BATCH_LIMIT,
    RETRY_CONCURRENCY,
    RETRY_MAX_SECONDS,
    DeliverySettings,
    SendOutcome,
    retry_delay_seconds,
)
from app.subscription.adapters.owner_settings import device_route, validate_webhook_url
from app.subscription.adapters.webhook_http import webhook_status

__all__ = [
    "MAX_ATTEMPTS",
    "RETRY_BASE_SECONDS",
    "RETRY_BATCH_LIMIT",
    "RETRY_CONCURRENCY",
    "RETRY_MAX_SECONDS",
    "deliver_device_event",
    "dispatch_after_commit",
    "due_event_filter",
    "enqueue_device_event",
    "requeue_exhausted_event",
    "retry_delay_seconds",
    "retry_due_device_events",
    "retry_pending_events",
    "validate_webhook_url",
]


logger = logging.getLogger("app.subscription.device_webhook")


def _utc_now() -> datetime:
    return datetime.now(UTC)


def _new_id() -> str:
    return str(uuid4())


async def enqueue_device_event(
    db: AsyncSession, event_type: str, subscription_uuid: UUID, hwid: str | None, details: dict | None = None
) -> str | None:
    route = await device_route(db, subscription_uuid)
    if route is None:
        return None
    return await application.enqueue_device_event(
        SqlDeviceEventEnqueue(db, route.admin_id, route.device_route), event_type, subscription_uuid, hwid, details,
        new_id=_new_id, clock=_utc_now,
    )


async def _send_signed(payload: dict, settings: DeliverySettings, secret: str) -> SendOutcome:
    try:
        body, headers = _signed_device_request(payload, secret)
        status = await webhook_status(settings.url, settings.allow_private_network, 5, body, headers)
        if not 200 <= status < 300:
            return SendOutcome(False, f"HTTP_{status}")
    except (httpx.HTTPError, ValueError) as exc:
        return SendOutcome(False, type(exc).__name__)
    return SendOutcome(True, None)


def _signed_device_request(payload: dict, secret: str) -> tuple[bytes, dict[str, str]]:
    body = json.dumps(payload, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()
    timestamp = str(int(datetime.now(UTC).timestamp()))
    signature = hmac.new(secret.encode(), timestamp.encode() + b"." + body, hashlib.sha256).hexdigest()
    return body, {
        "Content-Type": "application/json", "X-WayLane-Event": payload["type"],
        "X-WayLane-Event-ID": payload["id"], "X-WayLane-Timestamp": timestamp,
        "X-WayLane-Signature": "sha256=" + signature,
    }


def _delivery_service(admin_id: int | None = None) -> application.DeviceDelivery:
    return application.DeviceDelivery(
        SqlWebhookStore(GetDB, admin_id), _utc_now, _new_id, DeliveryLogs(logger),
    )


async def deliver_device_event(event_id: str, *, force: bool = False) -> bool:
    """One delivery attempt, or an explicit manual retry bypassing the delay."""
    async def send(payload: dict, settings: DeliverySettings) -> SendOutcome:
        return await _send_signed(payload, settings, settings.secret)

    return await _delivery_service().deliver(event_id, force, send=send)


def dispatch_after_commit(event_id: str) -> None:
    """Start one attempt on the active request loop; durable DB row survives crashes."""

    async def attempt():
        try:
            await deliver_device_event(event_id)
        except Exception:
            logger.exception("Device webhook event failed (id=%s)", event_id)

    asyncio.create_task(attempt())


async def retry_due_device_events(limit: int = RETRY_BATCH_LIMIT) -> dict:
    """Bounded scheduler pass; no busy loop or unbounded flood after a restart."""
    return await _delivery_service().retry_due(limit, deliver_device_event)


async def requeue_exhausted_event(event_id: str, *, admin_id: int | None = None) -> bool:
    """Explicit operator recovery resets a permanently exhausted event."""
    return await _delivery_service(admin_id).requeue_exhausted(event_id)


async def retry_pending_events(limit: int = 50, *, admin_id: int | None = None) -> dict:
    """Explicit admin replay of pending/failed events without their backoff delay."""

    async def delivery(event_id: str) -> bool:
        return await deliver_device_event(event_id, force=True)

    return await _delivery_service(admin_id).retry_pending(limit, delivery)
