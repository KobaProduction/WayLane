"""Node-scoped persistence only; no runtime connection, credentials or container action."""

from datetime import UTC, datetime

from sqlalchemy import insert, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.base import begin_immediate_if_sqlite
from app.db.models import (
    node_agent_operations,
    node_agent_registrations,
    node_agent_registry_settings,
    node_agent_xray_desired,
)
from app.models.node_operations import NodeOperationReport
from app.node_lifecycle.application import accept_report, complete_authenticated_reconnect, expire_abandoned
from app.node_lifecycle.domain import (
    ACTIVE_STATUSES,
    Conflict,
    Current,
    Expiration,
    ExpiryCandidate,
    Node,
    ReconnectCompletion,
    Report,
    ReportState,
    timeout_values,
)


class SQLQueueStore:
    def __init__(self, db):
        self.db = db

    async def lock_node(self, node):
        await begin_immediate_if_sqlite(self.db)
        fields = node_agent_registrations.c
        query = select(fields.status, fields.capabilities, fields.last_seen_at).where(
            fields.node_uuid == node,
        ).with_for_update()
        row = (await self.db.execute(query)).one_or_none()
        if row and row.status == "approved" and await self._reserved_by_xray_install(node):
            raise Conflict("An Xray version installation is in progress")
        return Node(row.status == "approved", tuple(row.capabilities or []), row.last_seen_at) if row else None

    async def _reserved_by_xray_install(self, node: str) -> bool:
        # The registration lock also fences confirmation of an Xray version install.
        fields = node_agent_xray_desired.c
        return await self.db.scalar(select(fields.release_install_operation_id).where(fields.node_uuid == node)) is not None

    async def has_repository(self, node, repository):
        fields = node_agent_registry_settings.c
        return bool(await self.db.scalar(select(fields.repository).where(
            fields.node_uuid == node, fields.repository == repository,
        )))

    async def lock_operation(self, node):
        fields = node_agent_operations.c
        query = select(fields.generation, fields.status, fields.created_at).where(fields.node_uuid == node).with_for_update()
        row = (await self.db.execute(query)).one_or_none()
        return Current(int(row.generation), row.status, row.created_at) if row else None

    async def expire(self, node, now):
        table = node_agent_operations
        await self.db.execute(update(table).where(table.c.node_uuid == node).values(**timeout_values(now)))

    async def write_and_commit(self, node, pending, *, exists):
        table = node_agent_operations
        query = update(table).where(table.c.node_uuid == node) if exists else insert(table).values(node_uuid=node)
        await self.db.execute(query.values(**pending.values()))
        await self.db.commit()


class _SQLRuntimeLifecycle:
    def __init__(self, db: AsyncSession):
        self.db = db

    async def expiry_candidate(self, node: str) -> ExpiryCandidate | None:
        row = (await self.db.execute(
            select(node_agent_operations.c.status, node_agent_operations.c.created_at)
            .where(node_agent_operations.c.node_uuid == node)
        )).one_or_none()
        return ExpiryCandidate(row.status, row.created_at) if row is not None else None

    async def expire_if_stale(self, node: str, change: Expiration) -> bool:
        fields = node_agent_operations.c
        changed = await self.db.execute(
            update(node_agent_operations)
            .where(fields.node_uuid == node, fields.status.in_(tuple(ACTIVE_STATUSES)), fields.created_at < change.cutoff)
            .values(**change.values())
        )
        return bool(changed.rowcount)

    async def finish_reconnect(self, node: str, change: ReconnectCompletion) -> None:
        action, status, phase = change.expected()
        fields = node_agent_operations.c
        await self.db.execute(
            update(node_agent_operations)
            .where(fields.node_uuid == node, fields.action == action, fields.status == status, fields.phase == phase)
            .values(**change.values())
        )

    async def commit(self) -> None:
        await self.db.commit()


async def expire_stale_node_operation(db: AsyncSession, node_uuid: str) -> bool:
    """Expire abandoned release commands without acquiring a write lock normally."""
    return await expire_abandoned(_SQLRuntimeLifecycle(db), node_uuid, lambda: datetime.now(UTC))


def as_dict(row) -> dict:
    if row is None:
        return {"generation": 0, "status": "idle", "action": None,
                "operation_id": None, "progress": 0, "phase": "idle", "error_code": None,
                "image": None, "previous_image": None}
    return {field: row[field] for field in (
        "operation_id", "generation", "action", "image", "previous_image",
        "status", "phase", "progress", "error_code", "created_at",
        "updated_at", "reported_at")}


class _SQLReports:
    def __init__(self, db: AsyncSession):
        self.db = db

    async def lock_and_read(self, node: str):
        await begin_immediate_if_sqlite(self.db)
        fields = node_agent_operations.c
        query = select(fields.operation_id, fields.generation, fields.status, fields.action, fields.image,
                       fields.progress).where(fields.node_uuid == node).with_for_update()
        row = (await self.db.execute(query)).one_or_none()
        return ReportState(*row) if row is not None else None

    async def write_and_commit(self, report: Report):
        await self.db.execute(update(node_agent_operations).where(
            node_agent_operations.c.node_uuid == report.node,
            node_agent_operations.c.operation_id == report.operation_id,
        ).values(status=report.status, phase=report.phase, progress=report.progress, error_code=report.error_code,
                 previous_image=report.previous_image, reported_at=datetime.now(UTC), updated_at=datetime.now(UTC)))
        await self.db.commit()


async def accept_node_operation_report(db: AsyncSession, node_uuid: str,
                                       generation: int, report: NodeOperationReport) -> bool:
    return await accept_report(_SQLReports(db), Report(
        node_uuid, str(report.operation_id), generation, report.image, report.status,
        report.phase, report.progress, report.error_code, report.previous_image,
    ))


async def complete_node_reconnect(db: AsyncSession, node_uuid: str) -> None:
    await complete_authenticated_reconnect(_SQLRuntimeLifecycle(db), node_uuid, lambda: datetime.now(UTC))
