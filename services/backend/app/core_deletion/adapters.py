from sqlalchemy import select

from app.db import AsyncSession
from app.db.models import node_agent_xray_desired


class SqlCoreAssignmentReader:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def has_persisted_binding(self, core_ids: list[int]) -> bool:
        result = await self.db.execute(
            select(node_agent_xray_desired.c.node_uuid)
            .where(node_agent_xray_desired.c.source_core_id.in_(core_ids))
            .limit(1)
        )
        return result.first() is not None
