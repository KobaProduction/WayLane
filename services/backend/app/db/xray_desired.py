"""Non-committing generation fences for all Xray desired-state writers."""

from collections.abc import Mapping

from sqlalchemy import insert, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import node_agent_xray_desired as desired


async def compare_write(
    db: AsyncSession, node: str, expected_generation: int, values: Mapping[str, object], *,
    expected_runtime_status: str | None = None,
) -> bool:
    """Write only the observed generation; caller owns any events and transaction."""
    statement = update(desired).where(desired.c.node_uuid == node, desired.c.generation == expected_generation)
    if expected_runtime_status is not None:
        statement = statement.where(desired.c.runtime_status == expected_runtime_status)
    return (await db.execute(statement.values(**values))).rowcount == 1


async def insert_initial(db: AsyncSession, node: str, values: Mapping[str, object]) -> bool:
    """A competing first writer wins the row; other SQL failures still propagate."""
    try:
        async with db.begin_nested():
            await db.execute(insert(desired).values(node_uuid=node, **values))
    except IntegrityError:
        # A current read also sees the winning row under repeatable-read isolation.
        row = await db.scalar(select(desired.c.node_uuid).where(desired.c.node_uuid == node).with_for_update())
        if row is None:
            raise
        return False
    return True
