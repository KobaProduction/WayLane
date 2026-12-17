"""Persist one authenticated binary result; never project or select native configuration."""

from datetime import UTC, datetime

from sqlalchemy import select, update

from app.db.base import begin_immediate_if_sqlite
from app.db.models import node_agent_awg_desired, node_agent_blazecore_desired, node_agent_xray_desired
from app.node_core_results.domain import Current
from app.node_events import append_node_event

TABLES = {"xray": node_agent_xray_desired, "awg": node_agent_awg_desired, "blazecore": node_agent_blazecore_desired}


class SQLResultStore:
    def __init__(self, db):
        self.db = db

    async def lock(self):
        await begin_immediate_if_sqlite(self.db)

    async def current(self, result):
        fields = TABLES[result.core].c
        query = select(fields.generation, fields.applied_generation, fields.action).where(fields.node_uuid == result.node)
        if result.core == "blazecore":
            query = query.with_for_update()
        row = (await self.db.execute(query)).one_or_none()
        return Current(row.generation, row.applied_generation, row.action) if row is not None else None

    async def write(self, result, applied):
        table = TABLES[result.core]
        stmt = update(table).where(table.c.node_uuid == result.node, table.c.generation == result.generation)
        await self.db.execute(stmt.values(applied_generation=applied.generation, runtime_status=result.status,
                                          last_error=applied.last_error, reported_at=datetime.now(UTC)))

    async def publish_event(self, result):
        await append_node_event(self.db, result.node, kind=f"{result.core}_result", core_id=result.core_id,
                                generation=result.generation, status=result.status)

    async def commit(self):
        await self.db.commit()
