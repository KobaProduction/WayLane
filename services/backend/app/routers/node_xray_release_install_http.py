"""Operator Xray install; accepts release identity and revision, never an image or raw config."""

from datetime import UTC, datetime
from time import time
from typing import Literal, TypedDict
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import UUID4, BaseModel, ConfigDict, Field, field_validator
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.base import get_db
from app.models.admin import AdminDetails
from app.operation.permissions import PermissionDenied, enforce_permission
from app.release_inventory.adapters.selection import verified_xray
from app.xray_release_catalog.domain import SelectionConflict
from app.xray_release_install.adapters import SqlInstall, available
from app.xray_release_install.application import Install
from app.xray_release_install.domain import MAX_GENERATION, Artifact, Conflict, Operation, Phase, current_phase

from .authentication import require_permission

router = APIRouter(tags=["Xray version install"])


class PrepareInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    release_id: str = Field(strict=True, pattern=r"^gh:[1-9][0-9]{0,20}$")
    catalog_revision: str = Field(strict=True, pattern=r"^[0-9a-f]{64}$")
    expected_generation: int = Field(strict=True, ge=1, lt=MAX_GENERATION)


class ConfirmInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_fingerprint: str = Field(strict=True, pattern=r"^[0-9a-f]{64}$")
    confirm_disruption: Literal[True]

    @field_validator("confirm_disruption", mode="before")
    @classmethod
    def explicit_confirmation(cls, value):
        if value is not True:
            raise ValueError("Explicit disruption confirmation required")
        return value


class InstallView(TypedDict):
    operation_id: str
    node_uuid: str
    phase: Phase
    fingerprint: str
    release_id: str
    version: str
    base_generation: int
    expires_at: datetime
    reason: str | None
    activation_ready: bool
    result_generation: int | None
    result_version: str | None
    active_generation: int | None
    active_version: str | None


def _reason(op: Operation, phase: Phase) -> str | None:
    if phase == "rollback_unknown":
        return "switch_unverified"
    if phase == "expired" and op.phase == "confirming":
        return "commit_not_dispatched"
    return op.reason


def _view(op: Operation, activation: bool, active: tuple[int, str] | None = None) -> InstallView:
    phase = current_phase(op, int(time()))
    generation, version = active if active else (None, None)
    return {"operation_id": op.operation_id, "node_uuid": op.baseline.node_uuid, "phase": phase,
            "fingerprint": op.fingerprint, "release_id": op.release_id, "version": op.artifact.version,
            "base_generation": op.baseline.generation, "expires_at": datetime.fromtimestamp(op.expires_at, UTC),
            "reason": _reason(op, phase), "activation_ready": phase == "prepared" and activation,
            "result_generation": op.result_generation, "result_version": op.result_version,
            "active_generation": generation, "active_version": version}


def _actor(admin: AdminDetails) -> int:
    if admin.id is None:
        raise HTTPException(403, "Persisted administrator required")
    return admin.id


def _denial(exc: Conflict) -> HTTPException:
    return HTTPException(404 if str(exc) == "node_not_registered" else 409, {"code": str(exc)})


async def _activation_ready(store: SqlInstall, op: Operation, admin: AdminDetails) -> bool:
    if admin.id != op.actor_id or current_phase(op, int(time())) != "prepared":
        return False
    try:
        enforce_permission(admin, "nodes", "update_core")
        return await store.preview_baseline(op.baseline.node_uuid) == op.baseline
    except (PermissionDenied, Conflict):
        return False


@router.get("/nodes/{node_uuid}/xray/release-install", response_model=InstallView | None)
async def read_xray_install(
    node_uuid: UUID, response: Response, db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("nodes", "read")),
    _: AdminDetails = Depends(require_permission("cores", "read")),
):
    node, store = str(node_uuid), SqlInstall(db)
    if await store.registration(node) is None:
        raise HTTPException(404, "Node not registered")
    response.headers["Cache-Control"] = "private, no-store"
    op = await store.current(node)
    if op is None:
        return None
    return _view(op, await _activation_ready(store, op, admin), await store.active_runtime(node))


@router.post("/nodes/{node_uuid}/xray/release-install", response_model=InstallView, status_code=202)
async def prepare_xray_install(
    node_uuid: UUID, body: PrepareInput, db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("nodes", "update_core")),
    _: AdminDetails = Depends(require_permission("cores", "read")),
):
    node, store = str(node_uuid), SqlInstall(db)
    actor = _actor(admin)
    registration = await store.registration(node)
    if registration is None:
        raise HTTPException(404, "Node not registered")
    if not available(registration):
        raise HTTPException(409, {"code": "node_not_ready"})
    await db.rollback()
    try:
        chosen = await verified_xray(body.release_id, body.catalog_revision)
        artifact = Artifact(chosen.image, chosen.version, chosen.source_sha)
        op = await Install(store, int(time())).prepare(node, actor, body.expected_generation, body.release_id, artifact)
    except SelectionConflict as exc:
        raise HTTPException(409, {"code": str(exc)}) from exc
    except Conflict as exc:
        raise _denial(exc) from exc
    return _view(op, False, await store.active_runtime(node))


@router.post("/nodes/{node_uuid}/xray/release-install/{operation_id}/confirm", response_model=InstallView, status_code=202)
async def confirm_xray_install(
    node_uuid: UUID, operation_id: UUID4, body: ConfirmInput, db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("nodes", "update_core")),
    _: AdminDetails = Depends(require_permission("cores", "read")),
):
    node, store = str(node_uuid), SqlInstall(db)
    try:
        op = await Install(store, int(time())).confirm(node, str(operation_id), _actor(admin), body.expected_fingerprint)
    except Conflict as exc:
        raise _denial(exc) from exc
    return _view(op, False, await store.active_runtime(node))
