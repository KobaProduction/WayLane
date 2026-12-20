"""A node registration is the shared serialization point for both Core controllers."""

from contextlib import contextmanager
from time import time

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import node_agent_blazecore_desired, node_agent_xray_desired, node_core_commands

SWITCH_RESULTS = ("ok", "error", "restored", "recovery_failed")


def power_in_flight(engine, node, generation):
    """A sent power change may have reached Docker even after its UI deadline."""
    fields = node_core_commands.c
    active = (fields.status == "sent") | ((fields.status == "pending") & (fields.expires_at > time()))
    return select(1).where(
        fields.node_uuid == node, fields.engine == engine, fields.generation == generation,
        fields.operation.in_(("disable", "enable")), active,
    ).exists()


@contextmanager
def switch_owner(db: AsyncSession, operation: str):
    """Only the transaction holding the registration and matching switch locks can act for it."""
    db.info["switch_owner"] = (db.sync_session.get_transaction(), operation)
    try:
        yield
    finally:
        db.info.pop("switch_owner", None)


def owned_operation(db: AsyncSession) -> str | None:
    transaction, operation = db.info.get("switch_owner", (None, None))
    if transaction is not None and transaction is db.sync_session.get_transaction():
        return operation
    return None


async def switching(db: AsyncSession, node: str) -> bool:
    fields = node_core_commands.c
    query = select(fields.operation_id).where(
        fields.node_uuid == node, fields.operation == "switch", fields.status.not_in(SWITCH_RESULTS),
    )
    active = await db.scalar(query)
    owner = owned_operation(db)
    return active != owner


async def core_slot_available(db: AsyncSession, node: str, *, starting_xray: bool) -> bool:
    """Caller holds the registration row lock, including on first deployment without a desired row."""
    if await switching(db, node):
        return False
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
