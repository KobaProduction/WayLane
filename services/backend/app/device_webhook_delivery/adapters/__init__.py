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
from app.subscription.adapters.owner_settings import (
    SigningKeyUnavailable,
    cancel_unroutable,
    config_of,
    routable_events,
    signing_secret,
)

from ..domain import MAX_ATTEMPTS, AttemptClaim, AttemptCompletion, ClaimedAttempt, DeliverySettings, PendingDeviceEvent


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
    def __init__(self, db: AsyncSession, admin_id: int, device_route: str) -> None:
        self.device_route = device_route
        self.db = db
        self.admin_id = admin_id

    async def find_subscription_uuid(self, identifier: UUID) -> UUID | None:
        return await self.db.scalar(select(Subscription.uuid).where(
            Subscription.uuid == identifier, Subscription.admin_id == self.admin_id,
        ))

    async def add_pending(self, event: PendingDeviceEvent) -> None:
        await self.db.execute(
            insert(subscription_device_events).values(
                id=event.id, admin_id=self.admin_id, event_type=event.kind, subscription_uuid=event.subscription_uuid,
                device_route=self.device_route, hwid=event.hwid, payload=event.payload, status="pending",
            )
        )


def _device_claim_eligible(candidate: AttemptClaim):
    if not candidate.force:
        return due_event_filter(candidate.now)
    columns = subscription_device_events.c
    return or_(
        columns.status.in_(("pending", "failed")),
        and_(columns.status == "sending", columns.lease_until < candidate.now),
    )


def _claim_device_event(candidate: AttemptClaim):
    columns = subscription_device_events.c
    return (
        update(subscription_device_events)
        .where(routable_events().exists())
        .where(columns.id == candidate.event_id, columns.attempts < MAX_ATTEMPTS, _device_claim_eligible(candidate))
        .values(
            status="sending", delivery_token=candidate.token, lease_until=candidate.lease_until,
            next_attempt_at=None, attempts=columns.attempts + 1,
        )
        .returning(columns.payload, columns.attempts)
    )


class SqlWebhookTransaction:
    def __init__(self, db: AsyncSession, admin_id: int | None = None) -> None:
        self.db = db
        self.admin_id = admin_id

    async def settings(self, event_id: str) -> DeliverySettings:
        query = routable_events().where(subscription_device_events.c.id == event_id)
        row = (await self.db.execute(query)).first()
        if not row:
            return DeliverySettings(False, None)
        config = config_of(row).device_events
        try:
            secret = signing_secret(row)
        except SigningKeyUnavailable:
            secret = None
        return DeliverySettings(config.webhook_enabled, config.webhook_url, config.allow_private_network, secret)

    async def claim(self, candidate: AttemptClaim) -> ClaimedAttempt | None:
        claimed = (await self.db.execute(_claim_device_event(candidate))).one_or_none()
        if claimed is None:
            await self.db.rollback()
            return None
        await self.db.commit()
        return ClaimedAttempt(dict(claimed.payload), claimed.attempts)

    async def cancel_unroutable(self) -> int:
        return (await cancel_unroutable(self.db)).rowcount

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
            select(subscription_device_events.c.id).where(routable_events().exists())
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
            select(subscription_device_events.c.id).where(routable_events().exists())
            .where(
                subscription_device_events.c.admin_id == self.admin_id if self.admin_id is not None else True,
                subscription_device_events.c.status.in_(("pending", "failed")),
                subscription_device_events.c.attempts < MAX_ATTEMPTS,
            )
            .order_by(subscription_device_events.c.created_at, subscription_device_events.c.id)
            .limit(limit)
        )).all()
        return list(rows)


class SqlWebhookStore:
    def __init__(self, sessions: Callable[[], AbstractAsyncContextManager[AsyncSession]], admin_id: int | None = None) -> None:
        self.sessions = sessions
        self.admin_id = admin_id

    @asynccontextmanager
    async def transaction(self) -> AsyncIterator[SqlWebhookTransaction]:
        async with self.sessions() as db:
            yield SqlWebhookTransaction(db, self.admin_id)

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
                    subscription_device_events.c.admin_id == self.admin_id if self.admin_id is not None else True,
                    subscription_device_events.c.id == identifier,
                    subscription_device_events.c.status == "exhausted", routable_events().exists(),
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
