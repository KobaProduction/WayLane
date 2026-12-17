"""Private, read-only correlation for targeted Xray editor applies.

The existing bounded node-events ledger stores only sanitized metadata. Its
UUID binds the authenticated principal, operation, target, saved revision and
expected generation. Missing/pruned evidence is unknown, never proof of apply.
"""

import json
from uuid import UUID, uuid5

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import node_agent_events as events, node_agent_xray_desired as desired
from app.models.admin import AdminDetails

_RECEIPT_NAMESPACE = UUID("dcc373ec-e52e-4d97-b326-35918c3872b3")


def receipt_key(
    actor: AdminDetails, operation: UUID, node: UUID, core: int, revision: int, generation: int
) -> UUID:
    binding = [
        actor.id,
        actor.username,
        actor.custom_api_key_id,
        str(operation),
        str(node),
        core,
        revision,
        generation,
    ]
    return uuid5(_RECEIPT_NAMESPACE, json.dumps(binding, ensure_ascii=True, separators=(",", ":")))


async def read_receipt(
    db: AsyncSession,
    actor: AdminDetails,
    operation: UUID,
    node: UUID,
    core: int,
    revision: int,
    generation: int,
) -> dict:
    key = receipt_key(actor, operation, node, core, revision, generation)
    stmt = (
        select(
            desired.c.generation,
            desired.c.applied_generation,
            desired.c.runtime_status,
            desired.c.source_core_id,
            desired.c.action,
        )
        .select_from(events.join(desired, desired.c.node_uuid == events.c.node_uuid))
        .where(
            events.c.event_uuid == str(key),
            events.c.node_uuid == str(node),
            events.c.kind == "desired_queued",
            events.c.core_id == "xray/default",
            events.c.generation == generation + 1,
        )
    )
    row = (await db.execute(stmt)).mappings().one_or_none()
    if row is None:
        return {"matched": False}
    return {
        "matched": True,
        "operation_id": str(operation),
        "saved_revision": revision,
        "node_uuid": str(node),
        **row,
    }
