"""SQL locking and generation fences for subscription-to-Node refreshes."""

from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.base import begin_immediate_if_sqlite
from app.db.models import node_agent_registrations, node_agent_xray_desired, node_agent_xray_managed_inbounds
from app.db.xray_desired import compare_write
from app.node_subscription_sync.application import enqueue_changes
from app.node_subscription_sync.domain import ReconcileConflict, Target
from app.xray_admission_projection.domain import ManagedSubscriptionError

MAX_TARGET_NODES = 256


class _SQLSubscriptionReconcile:
    def __init__(self, db: AsyncSession):
        self.db = db

    async def has_bindings(self) -> bool:
        query = select(node_agent_xray_managed_inbounds.c.node_uuid).limit(1)
        return await self.db.scalar(query) is not None

    async def begin(self):
        await begin_immediate_if_sqlite(self.db)

    async def lock_targets(self, limit: int) -> list[Target]:
        return await lock_refreshable_targets(self.db, limit=limit)

    async def compare_and_enqueue(self, current: Target, action: str) -> bool:
        return await stage_subscription_refresh(self.db, current.node, current.generation, action)

    async def rollback(self):
        await self.db.rollback()

    async def commit(self):
        await self.db.commit()


async def lock_refreshable_targets(
    db: AsyncSession, *, limit: int, after: str | None = None, node_uuid: str | None = None,
) -> list[Target]:
    fields = node_agent_xray_desired.c
    query = (
        select(fields.node_uuid, fields.generation, fields.applied_generation, fields.runtime_status, fields.action)
        # Lock only desired rows on dialects that do not honor FOR UPDATE OF.
        # Accounting can hold the Node registration while writing the watermark.
        .where(select(node_agent_registrations.c.node_uuid)
               .where(node_agent_registrations.c.node_uuid == fields.node_uuid,
                      node_agent_registrations.c.status == "approved")
               .exists())
        .where(fields.runtime_status.not_in(["stopped", "error"]))
        .where(fields.action != "stop")
        .where(select(node_agent_xray_managed_inbounds.c.node_uuid)
               .where(node_agent_xray_managed_inbounds.c.node_uuid == fields.node_uuid)
               .exists())
    )
    if after is not None:
        query = query.where(fields.node_uuid > after)
    if node_uuid is not None:
        query = query.where(fields.node_uuid == node_uuid)
    query = query.order_by(fields.node_uuid).limit(limit).with_for_update(of=node_agent_xray_desired)
    return [Target(*row) for row in (await db.execute(query)).all()]


async def stage_subscription_refresh(db: AsyncSession, node_uuid: str, generation: int, action: str) -> bool:
    return await compare_write(
        db, node_uuid, generation,
        {"generation": generation + 1, "action": action, "runtime_status": "pending", "last_error": None,
         "updated_at": datetime.now(UTC)},
    )


async def enqueue_managed_subscription_changes(db: AsyncSession, *, commit: bool = True) -> int:
    """Schedule an opted-in refresh, preserving explicit runtime actions and caller ownership."""
    try:
        return await enqueue_changes(_SQLSubscriptionReconcile(db), commit=commit, max_targets=MAX_TARGET_NODES)
    except ReconcileConflict as exc:
        raise ManagedSubscriptionError(str(exc)) from exc
