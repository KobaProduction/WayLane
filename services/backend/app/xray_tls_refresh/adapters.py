"""SQL ledger and desired-state fence; never hydrate certificate bodies here."""

from collections.abc import Sequence
from datetime import datetime
from typing import Protocol

from sqlalchemy import delete, func, insert, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import SessionTransaction

from app.db.models import node_agent_registrations as registry, node_agent_xray_desired as desired
from app.db.tls import agent_tls_bindings as bindings
from app.db.xray_tls_refresh import xray_tls_refresh_pending as pending
from app.xray_resources.adapters import queue_xray_refresh

from .application import XrayCertificateRefresh
from .domain import Deferred, Target


class QueueRefresh(Protocol):
    async def __call__(self, db: AsyncSession, uuid: str, *, expected_generation: int) -> bool: ...


class SqlTlsRefresh:
    def __init__(self, db: AsyncSession, queue: QueueRefresh) -> None:
        self.db = db
        self.enqueue = queue
        self._locked_bindings: tuple[SessionTransaction, str, frozenset[str]] | None = None

    def _active_transaction(self) -> SessionTransaction | None:
        session = self.db.sync_session
        transaction = session.get_nested_transaction() or session.get_transaction()
        return transaction if transaction is not None and transaction.is_active else None

    async def bound_nodes(self, preset: str) -> Sequence[str]:
        query = select(bindings.c.node_uuid).where(bindings.c.preset_id == preset).order_by(bindings.c.node_uuid)
        if self.db.get_bind().dialect.name not in ("mysql", "mariadb"):
            return (await self.db.scalars(query)).all()

        # Rotation acquired the parent lock. Keep this current, locked set for
        # the same transaction, rather than reverting to its older RR snapshot.
        nodes = (await self.db.scalars(query.with_for_update(read=True))).all()
        transaction = self._active_transaction()
        if transaction is not None:
            self._locked_bindings = transaction, preset, frozenset(nodes)
        return nodes

    async def lock_target(self, node: str) -> Target | None:
        fields = desired.c
        query = select(fields.generation, fields.runtime_status, fields.action, fields.config).where(
            fields.node_uuid == node,
        ).with_for_update()
        row = (await self.db.execute(query)).one_or_none()
        if row is None:
            return None
        approved = await self.db.scalar(select(registry.c.status).where(registry.c.node_uuid == node)) == "approved"
        return Target(row.generation, row.runtime_status, row.action, bool(row.config), approved)

    async def still_bound(self, node: str, presets: Sequence[str]) -> set[str]:
        if self._locked_bindings is not None and len(presets) == 1:
            transaction, preset, nodes = self._locked_bindings
            if presets[0] == preset and self._active_transaction() is transaction:
                return {preset} if node in nodes else set()

        # Retry has no rotation snapshot and must not lock bindings after the
        # desired row; a binding writer can already hold a binding lock.
        query = select(bindings.c.preset_id).where(bindings.c.node_uuid == node, bindings.c.preset_id.in_(presets))
        return set((await self.db.scalars(query)).all())

    async def queue(self, node: str, target: Target) -> bool:
        return await self.enqueue(self.db, node, expected_generation=target.generation)

    async def mark(self, node: str, preset: str, due_at: datetime) -> None:
        identity = (pending.c.node_uuid == node, pending.c.preset_id == preset)
        current = await self.db.scalar(select(pending.c.preset_id).where(*identity).with_for_update())
        values = {"attempts": 0, "next_attempt_at": due_at}
        if current is None:
            await self.db.execute(insert(pending).values(node_uuid=node, preset_id=preset, **values))
        else:
            await self.db.execute(update(pending).where(*identity).values(**values))

    async def due_for_node(self, node: str, now: datetime) -> Sequence[Deferred]:
        query = select(pending.c.preset_id, pending.c.attempts).where(
            pending.c.node_uuid == node, pending.c.next_attempt_at <= now,
        ).order_by(pending.c.preset_id).with_for_update()
        return [Deferred(*row) for row in (await self.db.execute(query)).all()]

    async def backoff(self, node: str, item: Deferred, due_at: datetime) -> None:
        await self.db.execute(update(pending).where(
            pending.c.node_uuid == node, pending.c.preset_id == item.preset,
        ).values(attempts=min(item.attempts + 1, 64), next_attempt_at=due_at))

    async def retire(self, node: str, preset: str) -> None:
        await self.db.execute(delete(pending).where(pending.c.node_uuid == node, pending.c.preset_id == preset))

    async def retire_all(self, node: str) -> None:
        await self.db.execute(delete(pending).where(pending.c.node_uuid == node))


def certificate_refresh(db: AsyncSession) -> XrayCertificateRefresh:
    return XrayCertificateRefresh(SqlTlsRefresh(db, queue_xray_refresh))


async def due_nodes(db: AsyncSession, now: datetime, *, limit: int = 16) -> Sequence[str]:
    due_at = func.min(pending.c.next_attempt_at)
    query = select(pending.c.node_uuid).where(pending.c.next_attempt_at <= now).group_by(
        pending.c.node_uuid,
    ).order_by(due_at, pending.c.node_uuid).limit(limit)
    return (await db.scalars(query)).all()
