"""SQL locking and generation fences for subscription-to-Node refreshes."""

from datetime import UTC, datetime

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.base import begin_immediate_if_sqlite
from app.db.core_occupancy import SWITCH_RESULTS, power_in_flight
from app.db.models import (
    node_agent_registrations,
    node_agent_xray_desired,
    node_agent_xray_managed_inbounds,
    node_core_commands,
)
from app.db.subscription_reconcile import lock_scoped_retry_ledger, stage_scoped_retries
from app.db.xray_assignment_view import xray_assignment_control_fields
from app.db.xray_desired import compare_write
from app.node_subscription_sync.application import enqueue_changes
from app.node_subscription_sync.domain import (
    MANUAL_SYNC_ACTION,
    MANUAL_SYNC_CAPABILITY,
    ManualSnapshot,
    ReconcileConflict,
    Target,
)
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
        # The durable worker also locks its ledger before touching desired generations.
        await lock_scoped_retry_ledger(self.db)
        return await lock_refreshable_targets(self.db, limit=limit)

    async def compare_and_enqueue(self, current: Target, action: str) -> bool:
        return await stage_subscription_refresh(self.db, current.node, current.generation, action)

    async def defer_blocked(self, nodes: list[str]) -> None:
        column = node_agent_xray_desired.c.node_uuid
        await stage_scoped_retries(self.db, select(column).where(column.in_(nodes)), datetime.now(UTC))

    async def rollback(self):
        await self.db.rollback()

    async def commit(self):
        await self.db.commit()


def _refreshable_targets_query():
    fields = node_agent_xray_desired.c
    return (
        select(fields.node_uuid, fields.generation, fields.applied_generation, fields.runtime_status, fields.action,
               fields.release_install_operation_id.is_not(None))
        # Lock only desired rows on dialects that do not honor FOR UPDATE OF.
        # Accounting can hold the Node registration while writing the watermark.
        .where(select(node_agent_registrations.c.node_uuid)
               .where(node_agent_registrations.c.node_uuid == fields.node_uuid,
                      node_agent_registrations.c.status == "approved")
               .exists())
        .where(or_(fields.runtime_status.not_in(["stopped", "error"]), fields.action == MANUAL_SYNC_ACTION,
                   fields.release_install_operation_id.is_not(None)))
        .where(fields.action != "stop")
        .where(select(node_agent_xray_managed_inbounds.c.node_uuid)
               .where(node_agent_xray_managed_inbounds.c.node_uuid == fields.node_uuid)
               .exists())
    )


def _runtime_change(node, generation):
    fields = node_core_commands.c
    switching = select(1).where(
        fields.node_uuid == node, fields.operation == "switch", fields.status.not_in(SWITCH_RESULTS),
    ).exists()
    return switching | power_in_flight("xray", node, generation)


async def lock_refreshable_targets(
    db: AsyncSession, *, limit: int, after: str | None = None, node_uuid: str | None = None,
) -> list[Target]:
    fields = node_agent_xray_desired.c
    query = _refreshable_targets_query()
    if after is not None:
        query = query.where(fields.node_uuid > after)
    if node_uuid is not None:
        query = query.where(fields.node_uuid == node_uuid)
    query = query.order_by(fields.node_uuid).limit(limit).with_for_update(of=node_agent_xray_desired)
    rows = (await db.execute(query)).all()
    if not rows:
        return []
    # A power command or switch may have committed while we waited for the desired locks.
    busy = select(fields.node_uuid).where(
        fields.node_uuid.in_([row.node_uuid for row in rows]),
        _runtime_change(fields.node_uuid, fields.generation),
    )
    changing = set(await db.scalars(busy))
    return [Target(*row, runtime_changing=row.node_uuid in changing) for row in rows]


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


def _manual_snapshot_query(node: str):
    registration, desired = node_agent_registrations, node_agent_xray_desired
    control = (
        select(registration.c.node_uuid, *xray_assignment_control_fields())
        .where(registration.c.node_uuid == node)
        .subquery()
    )
    managed = select(1).where(node_agent_xray_managed_inbounds.c.node_uuid == node).exists()
    fields = desired.c
    return (
        select(control.c.registration_status, control.c.capabilities, control.c.last_seen_at, control.c.lifecycle_active,
               fields.source_core_id, fields.generation, fields.applied_generation, fields.runtime_status, fields.action,
               fields.reported_at, fields.config.is_not(None).label("configured"), managed.label("managed"),
               (fields.release_install_operation_id.is_not(None)
                | _runtime_change(node, fields.generation)).label("runtime_busy"))
        .select_from(control.outerjoin(desired, desired.c.node_uuid == control.c.node_uuid))
    )


def _manual_snapshot(row) -> ManualSnapshot:
    caps = row["capabilities"] or ()
    return ManualSnapshot(
        row["source_core_id"], row["generation"], row["applied_generation"], row["runtime_status"], row["action"],
        row["reported_at"], row["last_seen_at"], row["registration_status"] == "approved",
        "xray.protobuf.binary" in caps and MANUAL_SYNC_CAPABILITY in caps,
        bool(row["managed"]), bool(row["configured"]), bool(row["lifecycle_active"] or row["runtime_busy"]),
    )


class SqlManualSync:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def _lock(self, node: str) -> None:
        await begin_immediate_if_sqlite(self.db)
        # Re-read lifecycle and admission after locking the same Node/desired rows as Xray assignment.
        desired, registration = node_agent_xray_desired, node_agent_registrations
        await self.db.execute(
            select(desired.c.node_uuid)
            .join(registration, registration.c.node_uuid == desired.c.node_uuid)
            .where(desired.c.node_uuid == node)
            .with_for_update(of=(desired, registration))
        )

    async def current(self, node: str, *, lock: bool = False) -> ManualSnapshot | None:
        if lock:
            await self._lock(node)
        row = (await self.db.execute(_manual_snapshot_query(node))).mappings().one_or_none()
        return _manual_snapshot(row) if row is not None else None

    async def queue(self, node: str, expected_generation: int, now: datetime) -> bool:
        # Keep the committed config, image, source and previous applied generation unchanged.
        return await compare_write(
            self.db, node, expected_generation,
            {"generation": expected_generation + 1, "action": MANUAL_SYNC_ACTION, "runtime_status": "pending",
             "last_error": None, "updated_at": now},
            expected_runtime_status="running",
        )

    async def rollback(self) -> None:
        await self.db.rollback()

    async def commit(self) -> None:
        await self.db.commit()
