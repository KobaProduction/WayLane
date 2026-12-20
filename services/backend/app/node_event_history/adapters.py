"""Sanitized, UUID-first WayLane Node lifecycle event history.

Events capture metadata only. Never persist raw Protobuf payloads, Xray
configuration, client identifiers, tokens or private certificate material.
"""
from __future__ import annotations

from datetime import UTC, datetime
from uuid import UUID, uuid4

from sqlalchemy import delete, insert, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.blazecore_control.domain.release import BLAZE_ERROR_CODES
from app.db.models import node_agent_events
from app.node_event_history.domain import validate_event

MAX_EVENTS_PER_NODE = 1000


XRAY_ERRORS = frozenset({
    "xray_apply_failed", "xray_release_recovery_required", "xray_installed_pin_unconfirmed",
    "xray_sync_invalid", "xray_sync_stale", "xray_sync_not_live", "xray_sync_unconfirmed", "xray_sync_failed",
})
RESULT_CODES = {"blazecore_result": BLAZE_ERROR_CODES, "xray_result": XRAY_ERRORS}
OPERATIONS = frozenset({"deploy", "stop", "reconfigure", "sync_users", "install", "restart", "update"})


def result_metadata(kind, status, operation, error_code):
    if kind not in RESULT_CODES:
        return {}
    fields = {}
    if operation in OPERATIONS:
        fields["operation"] = operation
    if status in {"error", "requires_restart"} and error_code in RESULT_CODES[kind]:
        fields["error_code"] = error_code
    return fields


async def append_node_event(
    db: AsyncSession,
    node_uuid: str,
    *,
    kind: str,
    status: str | None = None,
    core_id: str | None = None,
    generation: int | None = None,
    event_uuid: UUID | None = None,
    operation: str | None = None,
    error_code: str | None = None,
) -> None:
    """Append one whitelisted event without committing the caller's transaction."""
    validate_event(kind, status, core_id, generation)
    await db.execute(insert(node_agent_events).values(
        event_uuid=str(event_uuid if event_uuid is not None else uuid4()),
        node_uuid=node_uuid,
        created_at=datetime.now(UTC),
        kind=kind,
        status=status,
        core_id=core_id,
        generation=generation,
        **result_metadata(kind, status, operation, error_code),
    ))
    await _trim_history(db, node_uuid)


async def _trim_history(db: AsyncSession, node_uuid: str) -> None:
    stale = (
        select(node_agent_events.c.event_uuid)
        .where(node_agent_events.c.node_uuid == node_uuid)
        .order_by(node_agent_events.c.created_at.desc(),
                  node_agent_events.c.event_uuid.desc())
        .offset(MAX_EVENTS_PER_NODE)
    )
    await db.execute(delete(node_agent_events).where(
        node_agent_events.c.event_uuid.in_(stale)
    ))
