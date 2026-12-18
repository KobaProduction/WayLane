"""SQL coalescing watermark and same-transaction Node generation acknowledgement."""

from datetime import datetime

from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.base import begin_immediate_if_sqlite
from app.db.models import node_agent_registrations, node_agent_xray_managed_inbounds
from app.db.subscription_reconcile import (
    subscription_reconcile_deferred as deferred,
    subscription_reconcile_state as state,
)
from app.node_subscription_sync.adapters import lock_refreshable_targets, stage_subscription_refresh
from app.node_subscription_sync.domain import Target
from app.subscription.domain.reconcile_intents import Deferred, RefreshTarget, Sweep, retry_deadline


def _target(row: Target) -> RefreshTarget:
    return RefreshTarget(row.node, row.generation, row.next_action(), row.explicit_runtime_pending())


class SqlReconcileIntents:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db
        self.claimed: Sweep | None = None

    async def lock_sweep(self) -> Sweep | None:
        await begin_immediate_if_sqlite(self.db)
        # One short SQL transaction across workers, not an in-memory lease.
        columns = (
            state.c.requested_revision, state.c.active_revision, state.c.completed_revision,
            state.c.after_node_uuid, state.c.failures, state.c.next_attempt_at,
        )
        row = (await self.db.execute(select(*columns).where(state.c.id == 1).with_for_update())).one_or_none()
        self.claimed = Sweep(*row) if row is not None else None
        return self.claimed

    async def scan(self, cursor: str | None, limit: int) -> list[RefreshTarget]:
        return [_target(row) for row in await lock_refreshable_targets(self.db, after=cursor, limit=limit)]

    async def target(self, node_uuid: str) -> RefreshTarget | None:
        rows = await lock_refreshable_targets(self.db, node_uuid=node_uuid, limit=1)
        return _target(rows[0]) if rows else None

    async def is_opted_in(self, node_uuid: str) -> bool:
        # A stopped/failed desired state is temporary; the registration and opt-in decide retirement.
        registration, bindings = node_agent_registrations.c, node_agent_xray_managed_inbounds.c
        bound = select(1).where(bindings.node_uuid == node_uuid).exists()
        query = select(registration.node_uuid).where(
            registration.node_uuid == node_uuid, registration.status == "approved", bound,
        )
        return await self.db.scalar(query) is not None

    async def queue(self, target: RefreshTarget) -> bool:
        return await stage_subscription_refresh(self.db, target.node_uuid, target.generation, target.action)

    async def defer(self, node_uuid: str, due_at: datetime) -> None:
        # The singleton claim covers every deferred write, so this is not a racing upsert.
        existing = await self.db.scalar(select(deferred.c.node_uuid).where(deferred.c.node_uuid == node_uuid))
        if existing is None:
            await self.db.execute(deferred.insert().values(node_uuid=node_uuid, attempts=0, next_attempt_at=due_at))

    async def drop_deferred(self, node_uuid: str) -> None:
        await self.db.execute(delete(deferred).where(deferred.c.node_uuid == node_uuid))

    async def due_deferred(self, now: datetime, cursor: str | None, limit: int) -> list[Deferred]:
        query = select(deferred.c.node_uuid, deferred.c.attempts).where(deferred.c.next_attempt_at <= now)
        if cursor is not None:
            # The active pass will handle targets beyond its cursor. Avoid issuing them twice.
            query = query.where(deferred.c.node_uuid <= cursor)
        rows = (await self.db.execute(query.order_by(deferred.c.next_attempt_at, deferred.c.node_uuid).limit(limit))).all()
        return [Deferred(*row) for row in rows]

    async def retry_deferred(self, item: Deferred, due_at: datetime) -> None:
        await self.db.execute(
            update(deferred).where(deferred.c.node_uuid == item.node_uuid)
            .values(attempts=min(item.attempts + 1, 64), next_attempt_at=due_at)
        )

    async def advance(self, active: int, completed: int, cursor: str | None) -> None:
        await self.db.execute(
            update(state).where(state.c.id == 1).values(
                active_revision=active, completed_revision=completed, after_node_uuid=cursor,
                failures=0, next_attempt_at=None,
            )
        )

    async def commit(self) -> None:
        await self.db.commit()


async def backoff_failed_page(db: AsyncSession, claim: Sweep, now: datetime) -> None:
    if claim.requested <= claim.completed:
        return
    # Fencing prevents a failing worker's follow-up from overwriting newer progress or requests.
    failures = min(claim.failures + 1, 64)
    await db.execute(
        update(state).where(
            state.c.id == 1, state.c.requested_revision == claim.requested,
            state.c.active_revision == claim.active, state.c.completed_revision == claim.completed,
            state.c.after_node_uuid == claim.cursor, state.c.failures == claim.failures,
            state.c.next_attempt_at == claim.next_attempt,
        ).values(failures=failures, next_attempt_at=retry_deadline(now, failures))
    )
    await db.commit()
