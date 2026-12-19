"""A node registration is the shared serialization point for both Core controllers."""

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import node_agent_blazecore_desired, node_agent_xray_desired


async def core_slot_available(db: AsyncSession, node: str, *, starting_xray: bool) -> bool:
    """Caller holds the registration row lock, including on first deployment without a desired row."""
    other = node_agent_blazecore_desired if starting_xray else node_agent_xray_desired
    fields = other.c
    statement = select(
        fields.action, fields.generation, fields.applied_generation, fields.runtime_status, fields.reported_at,
    ).where(fields.node_uuid == node)
    row = (await db.execute(statement)).one_or_none()
    return row is None or (
        row.action == "stop" and row.runtime_status == "stopped"
        and row.applied_generation == row.generation and row.reported_at is not None
    )
