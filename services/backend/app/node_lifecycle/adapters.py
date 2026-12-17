"""Node-scoped persistence only; no runtime connection, credentials or container action."""

from sqlalchemy import insert, select, update

from app.db.base import begin_immediate_if_sqlite
from app.db.models import node_agent_operations, node_agent_registrations, node_agent_registry_settings
from app.node_lifecycle.domain import Current, Node, timeout_values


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
        return Node(row.status == "approved", tuple(row.capabilities or []), row.last_seen_at) if row else None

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
