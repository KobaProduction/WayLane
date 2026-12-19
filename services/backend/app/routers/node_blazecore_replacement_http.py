"""Read-only history of legacy archive replacements. New installations require OCI images."""

from datetime import UTC, datetime
from time import time
from typing import TypedDict
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.blazecore_replacement.adapters import SqlReplacement
from app.blazecore_replacement.domain import Operation, Phase, current_phase
from app.db.base import get_db
from app.models.admin import AdminDetails

from .authentication import require_permission

router = APIRouter(tags=["BlazeCore replacement"])


class ReplacementView(TypedDict):
    operation_id: str
    node_uuid: str
    phase: Phase
    fingerprint: str
    release_id: str
    version: str
    archive_digest: str
    base_generation: int
    base_profile_revision: int
    expires_at: datetime
    reason: str | None
    activation_ready: bool
    result_generation: int | None
    result_profile_revision: int | None
    result_epoch: str | None


def _view(op: Operation) -> ReplacementView:
    phase = current_phase(op, int(time()))
    return {"operation_id": op.operation_id, "node_uuid": op.baseline.node_uuid, "phase": phase,
            "fingerprint": op.fingerprint, "release_id": op.artifact.release_id, "version": op.artifact.version,
            "archive_digest": op.artifact.archive_digest, "base_generation": op.baseline.generation,
            "base_profile_revision": op.baseline.profile_revision, "expires_at": datetime.fromtimestamp(op.expires_at, UTC),
            "reason": _outcome_reason(op, phase),
            "activation_ready": False,
            "result_generation": op.result_generation, "result_profile_revision": op.result_profile_revision,
            "result_epoch": op.result_epoch}


def _outcome_reason(op: Operation, phase: Phase) -> str | None:
    if phase == "rollback_unknown":
        return op.reason or "switch_unverified"
    if phase == "expired" and op.phase == "confirming":
        return "commit_not_dispatched"
    return op.reason


async def _node(store: SqlReplacement, node: str):
    row = await store.registration(node)
    if row is None:
        raise HTTPException(404, "Node not registered")
    return row


@router.get("/nodes/{node_uuid}/blazecore/replacement", response_model=ReplacementView | None)
async def read_replacement(
    node_uuid: UUID, response: Response, db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("nodes", "read")),
    _: AdminDetails = Depends(require_permission("cores", "read")),
):
    store = SqlReplacement(db)
    await _node(store, str(node_uuid))
    response.headers["Cache-Control"] = "private, no-store"
    op = await store.current(str(node_uuid))
    return _view(op) if op else None
