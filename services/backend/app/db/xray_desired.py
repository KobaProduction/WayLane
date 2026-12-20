"""Non-committing generation fences for all Xray desired-state writers."""

from collections.abc import Mapping

from sqlalchemy import insert, or_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import node_agent_xray_desired as desired


async def compare_write(
    db: AsyncSession, node: str, expected_generation: int, values: Mapping[str, object], *,
    expected_runtime_status: str | None = None, runtime_report: bool = False,
) -> bool:
    """Write only the observed generation; caller owns any events and transaction."""
    statement = update(desired).where(desired.c.node_uuid == node, desired.c.generation == expected_generation)
    if "generation" in values:
        statement = statement.where(desired.c.release_install_operation_id.is_(None))
    if "image_version" in values:
        # Only the verified install protocol can switch an already pinned release.
        statement = statement.where(or_(
            desired.c.release_install_image.is_(None), desired.c.image_version == values["image_version"],
        ))
    if expected_runtime_status is not None:
        statement = statement.where(desired.c.runtime_status == expected_runtime_status)
    if runtime_report:
        # Power changes and switch expiry can win without advancing the generation.
        statement = statement.where(
            desired.c.runtime_status != "disabled",
            desired.c.last_error.is_distinct_from("switch_timeout"),
        )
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
