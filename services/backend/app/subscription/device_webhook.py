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
from datetime import UTC, datetime, timedelta
from urllib.parse import urlsplit
from uuid import UUID, uuid4

import httpx
from sqlalchemy import and_, insert, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import GetDB
from app.db.models import Subscription
from app.db.subscription_events import subscription_device_events
from app.settings import subscription_settings


async def load_device_settings() -> dict:
    return (await subscription_settings()).device_events.model_dump()


logger = logging.getLogger(__name__)

MAX_ATTEMPTS = 10
RETRY_BASE_SECONDS = 30
RETRY_MAX_SECONDS = 3600
RETRY_BATCH_LIMIT = 25
RETRY_CONCURRENCY = 4


def retry_delay_seconds(attempts: int) -> int:
    """Deterministic exponential backoff; first failure waits 30 seconds."""
    return min(RETRY_MAX_SECONDS, RETRY_BASE_SECONDS * (2 ** max(0, attempts - 1)))


def due_event_filter(now: datetime):
    """Return unclaimed, retry-eligible events; crash leases can expire."""
    return or_(
        subscription_device_events.c.status == "pending",
        and_(
            subscription_device_events.c.status == "failed",
            or_(
                subscription_device_events.c.next_attempt_at.is_(None),
                subscription_device_events.c.next_attempt_at <= now,
            ),
        ),
        and_(
            subscription_device_events.c.status == "sending",
            subscription_device_events.c.lease_until < now,
        ),
    )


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


async def enqueue_device_event(
    db: AsyncSession, event_type: str, subscription_uuid: UUID, hwid: str | None, details: dict | None = None
) -> str | None:
    # Do not permanently accumulate HWID data or webhooks while the feature is
    # disabled. When enabled, delivery failures remain durably retriable.
    if not (await load_device_settings())["webhook_enabled"]:
        return None
    # Only the canonical UUID crosses the provider boundary. Numeric database
    # keys, legacy usernames, and raw HWIDs never leave WayLane.
    subscription_uuid = await db.scalar(select(Subscription.uuid).where(Subscription.uuid == subscription_uuid))
    if subscription_uuid is None:
        return None
    event_id = str(uuid4())
    payload = {
        "id": event_id,
        "type": event_type,
        "subscription_uuid": str(subscription_uuid),
        "details": details or {},
        "occurred_at": datetime.now(UTC).isoformat(),
    }
    await db.execute(
        insert(subscription_device_events).values(
            id=event_id,
            event_type=event_type,
            subscription_uuid=subscription_uuid,
            hwid=hwid,
            payload=payload,
            status="pending",
        )
    )
    return event_id


async def deliver_device_event(event_id: str, *, force: bool = False) -> bool:
    """One delivery attempt, or an explicit manual retry bypassing the delay.

    Claiming and finalizing are fenced by an attempt-specific lease token, so
    parallel schedulers do not duplicate active attempts. The receiver must
    still deduplicate IDs after lost HTTP responses (at-least-once delivery).
    """
    secret = os.getenv("WAYLANE_DEVICE_WEBHOOK_SECRET", "")
    async with GetDB() as db:
        settings = await load_device_settings()
        if not settings["webhook_enabled"] or not settings["webhook_url"] or len(secret) < 32:
            return False

        now = datetime.now(UTC)
        claim_token = str(uuid4())
        eligible = (
            or_(
                subscription_device_events.c.status.in_(("pending", "failed")),
                and_(
                    subscription_device_events.c.status == "sending",
                    subscription_device_events.c.lease_until < now,
                ),
            )
            if force
            else due_event_filter(now)
        )
        stmt = (
            update(subscription_device_events)
            .where(
                subscription_device_events.c.id == event_id,
                subscription_device_events.c.attempts < MAX_ATTEMPTS,
                eligible,
            )
            .values(
                status="sending",
                delivery_token=claim_token,
                lease_until=now + timedelta(seconds=15),
                next_attempt_at=None,
                attempts=subscription_device_events.c.attempts + 1,
            )
            .returning(
                subscription_device_events.c.payload,
                subscription_device_events.c.attempts,
            )
        )
        claimed = (await db.execute(stmt)).one_or_none()
        if claimed is None:
            await db.rollback()
            return False
        await db.commit()
        payload = dict(claimed.payload)
        attempt = claimed.attempts
        url = settings["webhook_url"]

    try:
        validate_webhook_url(url, allow_private_network=settings.get("allow_private_network", False))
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

    finished_at = datetime.now(UTC)
    exhausted = not ok and attempt >= MAX_ATTEMPTS
    next_attempt_at = None if ok or exhausted else (finished_at + timedelta(seconds=retry_delay_seconds(attempt)))
    async with GetDB() as db:
        finalized = await db.execute(
            update(subscription_device_events)
            .where(
                subscription_device_events.c.id == event_id,
                subscription_device_events.c.status == "sending",
                subscription_device_events.c.delivery_token == claim_token,
            )
            .values(
                status="delivered" if ok else ("exhausted" if exhausted else "failed"),
                lease_until=None,
                delivery_token=None,
                next_attempt_at=next_attempt_at,
                last_error=error,
                delivered_at=finished_at if ok else None,
            )
        )
        await db.commit()
    if finalized.rowcount:
        if exhausted:
            logger.error(
                "Device webhook exhausted retries: event_id=%s attempts=%s reason=%s",
                event_id,
                attempt,
                error,
            )
        elif not ok:
            logger.warning(
                "Device webhook delivery failed: event_id=%s attempt=%s reason=%s next_retry_at=%s",
                event_id,
                attempt,
                error,
                next_attempt_at.isoformat(),
            )
        else:
            logger.info("Device webhook delivered: event_id=%s attempt=%s", event_id, attempt)
    return ok and bool(finalized.rowcount)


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
    now = datetime.now(UTC)
    async with GetDB() as db:
        # A crashed 10th delivery must not remain in "sending" forever.
        finished = await db.execute(
            update(subscription_device_events)
            .where(
                subscription_device_events.c.attempts >= MAX_ATTEMPTS,
                or_(
                    subscription_device_events.c.status == "failed",
                    and_(
                        subscription_device_events.c.status == "sending",
                        subscription_device_events.c.lease_until < now,
                    ),
                ),
            )
            .values(
                status="exhausted",
                lease_until=None,
                delivery_token=None,
                next_attempt_at=None,
            )
        )
        if finished.rowcount:
            await db.commit()
            logger.error("Device webhooks exhausted after recovery: count=%s", finished.rowcount)
        settings = await load_device_settings()
        if not settings["webhook_enabled"] or not settings["webhook_url"]:
            return {"selected": 0, "delivered": 0, "failed": 0}
        events = (
            await db.scalars(
                select(subscription_device_events.c.id)
                .where(
                    due_event_filter(now),
                    subscription_device_events.c.attempts < MAX_ATTEMPTS,
                )
                .order_by(
                    subscription_device_events.c.next_attempt_at,
                    subscription_device_events.c.created_at,
                    subscription_device_events.c.id,
                )
                .limit(max(1, min(limit, 100)))
            )
        ).all()
    semaphore = asyncio.Semaphore(RETRY_CONCURRENCY)

    async def attempt(event_id: str) -> bool:
        async with semaphore:
            try:
                return bool(await deliver_device_event(event_id))
            except Exception as exc:
                # A failed row stays pending or leased until expiry; do not
                # stop unrelated events because one delivery encounters an
                # unexpected DB/transport error. Never log raw event payloads.
                logger.error(
                    "Device webhook retry worker error: event_id=%s error_type=%s", event_id, type(exc).__name__
                )
                return False

    results = await asyncio.gather(*(attempt(event_id) for event_id in events))
    delivered = sum(results)
    if events:
        logger.info(
            "Device webhook retry batch: selected=%s delivered=%s deferred_or_failed=%s",
            len(events),
            delivered,
            len(events) - delivered,
        )
    return {"selected": len(events), "delivered": delivered, "failed": len(events) - delivered}


async def requeue_exhausted_event(event_id: str) -> bool:
    """Explicit operator recovery resets a permanently exhausted event."""
    async with GetDB() as db:
        changed = await db.execute(
            update(subscription_device_events)
            .where(
                subscription_device_events.c.id == event_id,
                subscription_device_events.c.status == "exhausted",
            )
            .values(
                status="pending",
                attempts=0,
                last_error=None,
                next_attempt_at=None,
                lease_until=None,
                delivery_token=None,
            )
        )
        await db.commit()
    if changed.rowcount:
        logger.warning("Device webhook manually requeued: event_id=%s", event_id)
    return bool(changed.rowcount)


async def retry_pending_events(limit: int = 50) -> dict:
    """Explicit admin replay of pending/failed events without their backoff delay."""
    async with GetDB() as db:
        events = (
            await db.scalars(
                select(subscription_device_events.c.id)
                .where(
                    subscription_device_events.c.status.in_(("pending", "failed")),
                    subscription_device_events.c.attempts < MAX_ATTEMPTS,
                )
                .order_by(
                    subscription_device_events.c.created_at,
                    subscription_device_events.c.id,
                )
                .limit(max(1, min(limit, 100)))
            )
        ).all()
    delivered = 0
    for event_id in events:
        delivered += bool(await deliver_device_event(event_id, force=True))
    return {"selected": len(events), "delivered": delivered, "failed": len(events) - delivered}
