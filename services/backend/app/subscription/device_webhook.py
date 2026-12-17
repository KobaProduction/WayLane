"""Signed, durable, best-effort-first device event delivery.

Record events in the *same transaction* as HWID modifications. Request handling
does not wait for arbitrary third-party callbacks. Undelivered events persist
until the configured scheduler role retries due events. One-shot manual
recovery stays available to operators without running monitoring here.
"""
import asyncio
import hashlib
import hmac
import ipaddress
import json
import logging
import os
from datetime import UTC, datetime
from urllib.parse import urlsplit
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
from app.settings import subscription_settings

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
    "load_device_settings",
    "requeue_exhausted_event",
    "retry_delay_seconds",
    "retry_due_device_events",
    "retry_pending_events",
    "validate_webhook_url",
]


async def load_device_settings() -> dict:
    return (await subscription_settings()).device_events.model_dump()


logger = logging.getLogger(__name__)


def validate_webhook_url(url: str, *, allow_private_network: bool = False) -> str:
    """Validate an operator-configured destination and require opt-in for internal hosts."""
    try:
        parts = urlsplit(url)
        host_value = parts.hostname
        _ = parts.port
    except ValueError as error:
        raise ValueError("Webhook URL is malformed") from error

    if (
        parts.scheme not in ("https", "http")
        or not host_value
        or parts.username
        or parts.password
        or parts.fragment
    ):
        raise ValueError("Webhook requires a valid HTTP(S) URL without credentials/fragment")

    host = host_value.rstrip(".").lower()
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        address = None

    local_dev = os.getenv("WAYLANE_WEBHOOK_ALLOW_LOCAL_TEST") == "1"
    if address is not None:
        if address.is_link_local or address.is_reserved or address.is_multicast or address.is_unspecified:
            raise ValueError("Link-local, reserved, multicast and unspecified webhook addresses are prohibited")
        if address.is_loopback and not local_dev:
            raise ValueError("Loopback webhook destinations are prohibited")
        internal_destination = not address.is_global
    else:
        if (host in {"localhost", "localhost.localdomain"} or host.endswith(".localhost")) and not local_dev:
            raise ValueError("Loopback webhook destinations are prohibited")
        internal_destination = (
            "." not in host
            or host.endswith((".internal", ".local", ".lan", ".home", ".home.arpa", ".intranet"))
        )

    if internal_destination and not allow_private_network and not local_dev:
        raise ValueError("Private/internal webhook destinations require explicit UI approval")

    if (
        parts.scheme != "https"
        and not local_dev
        and (not allow_private_network or not internal_destination)
    ):
        raise ValueError("Webhook URL must use HTTPS unless an internal HTTP destination is explicitly approved")

    return url


def _utc_now() -> datetime:
    return datetime.now(UTC)


def _new_id() -> str:
    return str(uuid4())


async def _webhook_enabled() -> bool:
    return (await load_device_settings())["webhook_enabled"]


async def _read_delivery_settings() -> DeliverySettings:
    settings = await load_device_settings()
    enabled = settings["webhook_enabled"]
    return DeliverySettings(
        enabled, settings["webhook_url"] if enabled else None, settings.get("allow_private_network", False),
    )


async def enqueue_device_event(
    db: AsyncSession, event_type: str, subscription_uuid: UUID, hwid: str | None, details: dict | None = None
) -> str | None:
    return await application.enqueue_device_event(
        SqlDeviceEventEnqueue(db), event_type, subscription_uuid, hwid, details,
        enabled=_webhook_enabled, new_id=_new_id, clock=_utc_now,
    )


async def _send_signed(payload: dict, settings: DeliverySettings, secret: str) -> SendOutcome:
    url = settings.url
    try:
        validate_webhook_url(url, allow_private_network=settings.allow_private_network)
        body = json.dumps(payload, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()
        timestamp = str(int(datetime.now(UTC).timestamp()))
        signature = hmac.new(secret.encode(), timestamp.encode() + b"." + body, hashlib.sha256).hexdigest()
        async with httpx.AsyncClient(timeout=5, trust_env=False, follow_redirects=False) as client:
            response = await client.post(
                url,
                content=body,
                headers={
                    "Content-Type": "application/json",
                    "X-WayLane-Event": payload["type"],
                    "X-WayLane-Event-ID": payload["id"],
                    "X-WayLane-Timestamp": timestamp,
                    "X-WayLane-Signature": "sha256=" + signature,
                },
            )
        response.raise_for_status()
        ok = True
        error = None
    except httpx.HTTPStatusError as exc:
        ok = False
        # Log only a numeric response status, not headers or bodies that may
        # contain secrets from the recipient.
        error = f"HTTP_{exc.response.status_code}"
    except (httpx.HTTPError, ValueError) as exc:
        ok = False
        error = type(exc).__name__  # No secrets, payloads or arbitrary server responses in logs.
    return SendOutcome(ok, error)


def _delivery_service() -> application.DeviceDelivery:
    return application.DeviceDelivery(
        SqlWebhookStore(GetDB), _read_delivery_settings, _utc_now, _new_id, DeliveryLogs(logger),
    )


async def deliver_device_event(event_id: str, *, force: bool = False) -> bool:
    """One delivery attempt, or an explicit manual retry bypassing the delay."""
    secret = os.getenv("WAYLANE_DEVICE_WEBHOOK_SECRET", "")

    async def send(payload: dict, settings: DeliverySettings) -> SendOutcome:
        return await _send_signed(payload, settings, secret)

    return await _delivery_service().deliver(event_id, force, signing_ready=len(secret) >= 32, send=send)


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


async def requeue_exhausted_event(event_id: str) -> bool:
    """Explicit operator recovery resets a permanently exhausted event."""
    return await _delivery_service().requeue_exhausted(event_id)


async def retry_pending_events(limit: int = 50) -> dict:
    """Explicit admin replay of pending/failed events without their backoff delay."""

    async def delivery(event_id: str) -> bool:
        return await deliver_device_event(event_id, force=True)

    return await _delivery_service().retry_pending(limit, delivery)
