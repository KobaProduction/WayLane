"""WayLane replacement endpoints. No raw image, URLs, credentials or profile bodies accepted."""

from dataclasses import asdict
from datetime import UTC, datetime
from time import time
from typing import Literal, TypedDict
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import UUID4, BaseModel, ConfigDict, Field, field_validator
from sqlalchemy.ext.asyncio import AsyncSession

from app.blazecore_release_catalog.adapters import read_archive_catalog, resolve_archive_choice
from app.blazecore_release_catalog.domain import ArchiveSelectionConflict
from app.blazecore_replacement.adapters import SqlReplacement, available
from app.blazecore_replacement.application import Replacement
from app.blazecore_replacement.domain import MAX_GENERATION, Artifact, Conflict, Operation, Phase, current_phase
from app.db.base import get_db
from app.models.admin import AdminDetails
from app.operation.permissions import PermissionDenied, enforce_permission

from .authentication import require_permission

router = APIRouter(tags=["BlazeCore replacement"])


class PrepareInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    release_id: str = Field(strict=True, pattern=r"^gh:[1-9][0-9]{0,20}$")
    catalog_revision: str = Field(strict=True, min_length=1, max_length=128)
    expected_digest: str = Field(strict=True, pattern=r"^sha256:[a-f0-9]{64}$")
    expected_generation: int = Field(strict=True, ge=1, lt=MAX_GENERATION)
    expected_profile_revision: int = Field(strict=True, ge=0, le=MAX_GENERATION)


class ConfirmInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_fingerprint: str = Field(strict=True, pattern=r"^[a-f0-9]{64}$")
    confirm_disruption: Literal[True]

    @field_validator("confirm_disruption", mode="before")
    @classmethod
    def explicit_confirmation(cls, value):
        if value is not True:
            raise ValueError("Explicit disruption confirmation required")
        return value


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


class ArchiveView(TypedDict):
    provider: str
    id: str
    tag: str
    version: str
    source_sha: str | None
    published_at: datetime
    archive_digest: str
    status: Literal["preparable", "incompatible_node"]
    reason: str | None


class ArchiveCatalogView(TypedDict):
    catalog_revision: str
    observed_at: datetime
    status: Literal["ready", "unavailable"]
    releases: list[ArchiveView]


def _view(op: Operation, activation: bool) -> ReplacementView:
    phase = current_phase(op, int(time()))
    return {"operation_id": op.operation_id, "node_uuid": op.baseline.node_uuid, "phase": phase,
            "fingerprint": op.fingerprint, "release_id": op.artifact.release_id, "version": op.artifact.version,
            "archive_digest": op.artifact.archive_digest, "base_generation": op.baseline.generation,
            "base_profile_revision": op.baseline.profile_revision, "expires_at": datetime.fromtimestamp(op.expires_at, UTC),
            "reason": _outcome_reason(op, phase),
            "activation_ready": phase == "prepared" and activation,
            "result_generation": op.result_generation, "result_profile_revision": op.result_profile_revision,
            "result_epoch": op.result_epoch}


def _outcome_reason(op: Operation, phase: Phase) -> str | None:
    if phase == "rollback_unknown":
        return op.reason or "switch_unverified"
    if phase == "expired" and op.phase == "confirming":
        return "commit_not_dispatched"
    return op.reason


async def _activation_ready(store: SqlReplacement, op: Operation, admin: AdminDetails) -> bool:
    if admin.id != op.approver_id or current_phase(op, int(time())) != "prepared":
        return False
    try:
        enforce_permission(admin, "nodes", "update_core")
        return await store.preview_baseline(op.baseline.node_uuid) == op.baseline
    except (PermissionDenied, Conflict):
        return False


async def _node(store: SqlReplacement, node: str):
    row = await store.registration(node)
    if row is None:
        raise HTTPException(404, "Node not registered")
    return row


def _actor(admin: AdminDetails) -> int:
    if admin.id is None:
        raise HTTPException(403, "Persisted administrator required")
    return admin.id


def _denial(exc: Conflict) -> HTTPException:
    return HTTPException(404 if str(exc) == "node_not_registered" else 409, {"code": str(exc)})


def _entry(item, preparable: bool) -> ArchiveView:
    release = item.release
    return {"provider": "github_linux_amd64_archive_v1", "id": release.id, "tag": release.tag,
            "version": release.version, "source_sha": release.source_sha, "published_at": release.published_at,
            "archive_digest": item.archive_digest, "status": "preparable" if preparable else "incompatible_node",
            "reason": None if preparable else "node_not_ready"}


@router.get("/nodes/{node_uuid}/blazecore/replacement/releases", response_model=ArchiveCatalogView)
async def archives_for_replacement(
    node_uuid: UUID, response: Response, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "read")),
):
    node = await _node(SqlReplacement(db), str(node_uuid))
    response.headers["Cache-Control"] = "private, no-store"
    snapshot = await read_archive_catalog()
    return {"catalog_revision": snapshot.revision, "observed_at": snapshot.observed_at, "status": snapshot.status,
            "releases": [_entry(item, available(node)) for item in snapshot.candidates]}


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
    return _view(op, await _activation_ready(store, op, admin)) if op else None


@router.post("/nodes/{node_uuid}/blazecore/replacement", response_model=ReplacementView, status_code=202)
async def prepare_replacement(
    node_uuid: UUID, body: PrepareInput, db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("nodes", "update_core")),
    _: AdminDetails = Depends(require_permission("cores", "read")),
):
    store = SqlReplacement(db)
    node = await _node(store, str(node_uuid))
    actor = _actor(admin)
    if not available(node):
        raise HTTPException(409, {"code": "node_not_ready"})
    await db.rollback()  # No database transaction during public artifact proof.
    try:
        selected = await resolve_archive_choice(body.release_id, body.catalog_revision, body.expected_digest)
    except ArchiveSelectionConflict as exc:
        raise HTTPException(409, {"code": exc.reason}) from exc
    service = Replacement(store, int(time()))
    try:
        artifact = Artifact(provider=selected.provider, **asdict(selected))
        op = await service.prepare(str(node_uuid), actor, body.expected_generation, body.expected_profile_revision, artifact)
    except Conflict as exc:
        raise _denial(exc) from exc
    return _view(op, False)


@router.post("/nodes/{node_uuid}/blazecore/replacement/{operation_id}/confirm", response_model=ReplacementView, status_code=202)
async def confirm_replacement(
    node_uuid: UUID, operation_id: UUID4, body: ConfirmInput, db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("nodes", "update_core")),
    _: AdminDetails = Depends(require_permission("cores", "read")),
):
    service = Replacement(SqlReplacement(db), int(time()))
    try:
        op = await service.confirm(str(node_uuid), str(operation_id), _actor(admin), body.expected_fingerprint)
    except Conflict as exc:
        raise _denial(exc) from exc
    return _view(op, False)
