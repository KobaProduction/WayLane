"""SQL lease, persistence and diagnostic sinks for signed device events."""

from __future__ import annotations

import logging
from collections.abc import AsyncIterator, Callable
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from datetime import datetime
from uuid import UUID

from sqlalchemy import and_, insert, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Subscription
from app.db.subscription_events import subscription_device_events

from .domain import MAX_ATTEMPTS, AttemptClaim, AttemptCompletion, ClaimedAttempt, PendingDeviceEvent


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


class SqlDeviceEventEnqueue:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def find_subscription_uuid(self, identifier: UUID) -> UUID | None:
        return await self.db.scalar(select(Subscription.uuid).where(Subscription.uuid == identifier))

    async def add_pending(self, event: PendingDeviceEvent) -> None:
        await self.db.execute(
            insert(subscription_device_events).values(
                id=event.id, event_type=event.kind, subscription_uuid=event.subscription_uuid,
                hwid=event.hwid, payload=event.payload, status="pending",
            )
        )


class SqlWebhookTransaction:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def claim(self, candidate: AttemptClaim) -> ClaimedAttempt | None:
        eligible = (
            or_(
                subscription_device_events.c.status.in_(("pending", "failed")),
                and_(
                    subscription_device_events.c.status == "sending",
                    subscription_device_events.c.lease_until < candidate.now,
                ),
            )
            if candidate.force
            else due_event_filter(candidate.now)
        )
        stmt = (
            update(subscription_device_events)
            .where(
                subscription_device_events.c.id == candidate.event_id,
                subscription_device_events.c.attempts < MAX_ATTEMPTS,
                eligible,
            )
            .values(
                status="sending", delivery_token=candidate.token, lease_until=candidate.lease_until,
                next_attempt_at=None, attempts=subscription_device_events.c.attempts + 1,
            )
            .returning(subscription_device_events.c.payload, subscription_device_events.c.attempts)
        )
        claimed = (await self.db.execute(stmt)).one_or_none()
        if claimed is None:
            await self.db.rollback()
            return None
        await self.db.commit()
        return ClaimedAttempt(dict(claimed.payload), claimed.attempts)

    async def exhaust_expired(self, now: datetime) -> int:
        # A crashed last attempt must not stay in sending forever.
        finished = await self.db.execute(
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
            .values(status="exhausted", lease_until=None, delivery_token=None, next_attempt_at=None)
        )
        return finished.rowcount

    async def commit(self) -> None:
        await self.db.commit()

    async def due_events(self, now: datetime, limit: int) -> list[str]:
        rows = (await self.db.scalars(
            select(subscription_device_events.c.id)
            .where(due_event_filter(now), subscription_device_events.c.attempts < MAX_ATTEMPTS)
            .order_by(
                subscription_device_events.c.next_attempt_at,
                subscription_device_events.c.created_at,
                subscription_device_events.c.id,
            )
            .limit(limit)
        )).all()
        return list(rows)

    async def pending_events(self, limit: int) -> list[str]:
        rows = (await self.db.scalars(
            select(subscription_device_events.c.id)
            .where(
                subscription_device_events.c.status.in_(("pending", "failed")),
                subscription_device_events.c.attempts < MAX_ATTEMPTS,
            )
            .order_by(subscription_device_events.c.created_at, subscription_device_events.c.id)
            .limit(limit)
        )).all()
        return list(rows)


class SqlWebhookStore:
    def __init__(self, sessions: Callable[[], AbstractAsyncContextManager[AsyncSession]]) -> None:
        self.sessions = sessions

    @asynccontextmanager
    async def transaction(self) -> AsyncIterator[SqlWebhookTransaction]:
        async with self.sessions() as db:
            yield SqlWebhookTransaction(db)

    async def finish(self, claim: AttemptClaim, completion: AttemptCompletion) -> bool:
        async with self.sessions() as db:
            finalized = await db.execute(
                update(subscription_device_events)
                .where(
                    subscription_device_events.c.id == claim.event_id,
                    subscription_device_events.c.status == "sending",
                    subscription_device_events.c.delivery_token == claim.token,
                )
                .values(
                    status=completion.status, lease_until=None, delivery_token=None,
                    next_attempt_at=completion.next_attempt_at, last_error=completion.error,
                    delivered_at=completion.delivered_at,
                )
            )
            await db.commit()
        return bool(finalized.rowcount)

    async def requeue(self, identifier: str) -> bool:
        async with self.sessions() as db:
            changed = await db.execute(
                update(subscription_device_events)
                .where(
                    subscription_device_events.c.id == identifier,
                    subscription_device_events.c.status == "exhausted",
                )
                .values(
                    status="pending", attempts=0, last_error=None,
                    next_attempt_at=None, lease_until=None, delivery_token=None,
                )
            )
            await db.commit()
        return bool(changed.rowcount)


class DeliveryLogs:
    def __init__(self, logger: logging.Logger) -> None:
        self.logger = logger

    def completed(self, event: str, attempt: int, completion: AttemptCompletion) -> None:
        if completion.status == "exhausted":
            self.logger.error(
                "Device webhook exhausted retries: event_id=%s attempts=%s reason=%s",
                event, attempt, completion.error,
            )
        elif completion.status == "failed":
            self.logger.warning(
                "Device webhook delivery failed: event_id=%s attempt=%s reason=%s next_retry_at=%s",
                event, attempt, completion.error, completion.next_attempt_at.isoformat(),
            )
        else:
            self.logger.info("Device webhook delivered: event_id=%s attempt=%s", event, attempt)

    def exhausted_on_recovery(self, count: int) -> None:
        self.logger.error("Device webhooks exhausted after recovery: count=%s", count)

    def failed_worker(self, event: str, error: Exception) -> None:
        self.logger.error(
            "Device webhook retry worker error: event_id=%s error_type=%s", event, type(error).__name__,
        )

    def batch(self, selected: int, delivered: int) -> None:
        self.logger.info(
            "Device webhook retry batch: selected=%s delivered=%s deferred_or_failed=%s",
            selected, delivered, selected - delivered,
        )

    def requeued(self, identifier: str) -> None:
        self.logger.warning("Device webhook manually requeued: event_id=%s", identifier)
