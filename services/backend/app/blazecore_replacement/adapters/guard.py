"""Cross-context write exclusion after a scoped confirmation, never during preparation."""

from time import time

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import node_agent_blazecore_replacements

from ..domain import delivery_state, projected_phase, switching


async def replacement_switching(db: AsyncSession, node: str) -> bool:
    # Called under the same registration lock used to confirm a replacement.
    table = node_agent_blazecore_replacements
    query = select(table.c.phase, table.c.expires_at, table.c.outcome).where(table.c.node_uuid == node)
    row = (await db.execute(query)).one_or_none()
    if row is None:
        return False
    delivery = delivery_state(row.phase, row.outcome)
    phase = projected_phase(row.phase, row.expires_at, row.outcome.get("commit_deadline"), delivery, int(time()))
    return switching(phase)
