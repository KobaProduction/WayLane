"""SQL ledger and desired-state fence; never hydrate certificate bodies here."""

from collections.abc import Sequence
from datetime import datetime
from typing import Protocol

from sqlalchemy import Text, cast, delete, func, insert, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import node_agent_registrations as registry, node_agent_xray_desired as desired
from app.db.xray_tls_refresh import xray_tls_refresh_pending as pending
from app.tls_material.adapters.xray import certificate_ids

from .domain import Deferred, Target


class QueueRefresh(Protocol):
    async def __call__(self, db: AsyncSession, uuid: str, *, expected_generation: int) -> bool: ...


class SqlTlsRefresh:
    def __init__(self, db: AsyncSession, queue: QueueRefresh) -> None:
        self.db = db
        self.enqueue = queue

    async def bound_nodes(self, preset: str) -> Sequence[str]:
        query = select(desired.c.node_uuid, desired.c.config).where(cast(desired.c.config, Text).contains(preset))
        if self.db.get_bind().dialect.name in {"mysql", "mariadb"}:
            query = query.order_by(desired.c.node_uuid).with_for_update()
        return [node for node, config in await self.db.execute(query) if preset in certificate_ids(config)]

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
        query = select(desired.c.config).where(desired.c.node_uuid == node).with_for_update()
        return certificate_ids(await self.db.scalar(query)).intersection(presets)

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


async def due_nodes(db: AsyncSession, now: datetime, *, limit: int = 16) -> Sequence[str]:
    due_at = func.min(pending.c.next_attempt_at)
    query = select(pending.c.node_uuid).where(pending.c.next_attempt_at <= now).group_by(
        pending.c.node_uuid,
    ).order_by(due_at, pending.c.node_uuid).limit(limit)
    return (await db.scalars(query)).all()
