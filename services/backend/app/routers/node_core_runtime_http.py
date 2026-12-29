"""Pick a release before assigning a configuration. Never accept arbitrary images or commands."""

import asyncio
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy.ext.asyncio import AsyncSession

from app.core_runtime.adapters import node_commands as runtime, switching
from app.db.base import get_db
from app.models.admin import AdminDetails
from app.models.blazecore_release import OfficialSelectionInput
from app.nats.node_presence import follow_progress, subscribe
from app.release_inventory.adapters.selection import verified_xray
from app.xray_release_catalog.domain import SelectionConflict
from app.xray_release_install.adapters import SqlInstall, available

from .authentication import oauth2_scheme, require_permission
from .node_blazecore_catalog_http import checked_release
from .node_connections_http import router as connections_router
from .node_core_logs_http import router as log_stream_router
from .node_outbound_latency_http import router as latency_router
from .node_presence_http import _authorized, _frame

router = APIRouter(tags=["Core runtime"], prefix="/nodes/{node_uuid}/runtime")


router.include_router(log_stream_router)
router.include_router(connections_router)
router.include_router(latency_router)


class Target(BaseModel):
    model_config = ConfigDict(extra="forbid")
    engine: Literal["xray", "blazecore"]
    expected_generation: int = Field(strict=True, ge=0, lt=2147483647)


class Install(Target):
    engine: Literal["xray"]
    release_id: str = Field(strict=True, pattern=r"^gh:[1-9][0-9]{0,15}$")
    catalog_revision: str = Field(strict=True, pattern=r"^[0-9a-f]{64}$")


class BlazePrepare(Target):
    engine: Literal["blazecore"]
    release: OfficialSelectionInput


async def _verified(body, *, preparing=False):
    try:
        chosen = await verified_xray(body.release_id, body.catalog_revision, preparing=preparing)
        return {"image": chosen.image, "version": chosen.version}
    except SelectionConflict as exc:
        raise HTTPException(409, {"code": str(exc)}) from exc


async def _queue(db, node, action, body, artifact=None):
    try:
        return await runtime.enqueue(db, str(node), body.engine, action, body.expected_generation, artifact)
    except runtime.Conflict as exc:
        raise HTTPException(409, {"code": str(exc)}) from exc


@router.post("/prepare-install", status_code=204)
async def prepare_install(
    node_uuid: UUID, body: Install | BlazePrepare, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "update_core")),
    _read: AdminDetails = Depends(require_permission("cores", "read")),
):
    await _prepare_artifact(db, str(node_uuid), body)
    return Response(status_code=204)


async def _prepare_artifact(db, node: str, body: Install | BlazePrepare) -> dict:
    if isinstance(body, BlazePrepare):
        entry = await checked_release(db, node, body.release, body.expected_generation, preparing=True)
        review = {"choice": body.release.model_dump(), "source_sha": entry.release.source_sha}
        return {"image": entry.image, "version": entry.release.version, "review": review}
    registration = await SqlInstall(db).registration(node)
    await db.rollback()
    if not available(registration) or runtime.CAPABILITY not in registration["capabilities"]:
        raise HTTPException(409, {"code": "node_not_ready"})
    choice = {"release_id": body.release_id, "catalog_revision": body.catalog_revision}
    return {**await _verified(body, preparing=True), "review": {"choice": choice}}


@router.post("/stage-install", status_code=202)
async def stage_install(
    node_uuid: UUID, body: Install | BlazePrepare, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "update_core")),
    _read: AdminDetails = Depends(require_permission("cores", "read")),
):
    artifact = await _prepare_artifact(db, str(node_uuid), body)
    return await _queue(db, node_uuid, "prepare", body, artifact)


class Origin(BaseModel):
    model_config = ConfigDict(extra="forbid")
    engine: Literal["xray", "blazecore"]
    generation: int = Field(strict=True, gt=0, le=2147483640)
    status: Literal["running", "disabled"]
    config_id: str | None = Field(default=None, max_length=64)
    profile_revision: int | None = Field(default=None, strict=True, ge=0)
    source_config_revision: int | None = Field(default=None, strict=True, ge=0)


class Selection(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: UUID | int = Field(union_mode="left_to_right")
    revision: int | None = Field(default=None, strict=True, ge=1)


    @model_validator(mode="after")
    def check_selection(self):
        if isinstance(self.id, UUID) != (self.revision is not None):
            raise ValueError("A document requires a revision")
        if isinstance(self.id, int) and not 0 < self.id < 2**63:
            raise ValueError("Invalid editor profile")
        return self


class SwitchRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    request_id: UUID
    source: Origin
    target: Install | BlazePrepare | Target
    config: Selection | None = None


@router.post("/switch", status_code=202)
async def switch_core(
    node_uuid: UUID, body: SwitchRequest, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "update_core")),
    _read: AdminDetails = Depends(require_permission("cores", "read")),
):
    node = str(node_uuid)
    target = body.target
    if target.engine == "blazecore" and body.config and not body.config.revision:
        raise HTTPException(422, {"code": "invalid_configuration"})
    artifact = await _prepare_artifact(db, node, target) if isinstance(target, (Install, BlazePrepare)) else None
    config = body.config.model_dump(mode="json") if body.config else None
    try:
        return await switching.start(db, node, target.engine, target.expected_generation, artifact,
                                     body.source.model_dump(), config, str(body.request_id))
    except runtime.Conflict as exc:
        raise HTTPException(409, {"code": str(exc)}) from exc
    except switching.FAILURES as exc:
        raise HTTPException(409, {"code": "configuration_changed"}) from exc


@router.get("/switch")
async def read_switch(
    node_uuid: UUID, response: Response, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "update_core")),
    _read: AdminDetails = Depends(require_permission("nodes", "read")),
):
    response.headers["Cache-Control"] = "private, no-store"
    row = await switching.current(db, str(node_uuid))
    return switching.public(row) if row else None


@router.post("/install", status_code=202)
async def install_core(
    node_uuid: UUID, body: Install, db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("nodes", "update_core")),
    _: AdminDetails = Depends(require_permission("cores", "read")),
):
    choice = {"release_id": body.release_id, "catalog_revision": body.catalog_revision}
    staged = await runtime.prepared_release(db, str(node_uuid), body.engine, body.expected_generation, choice)
    await db.rollback()
    artifact = {key: staged[key] for key in ("version", "image")} if staged else await _verified(body)
    return await _queue(db, node_uuid, "install", body, artifact)


@router.post("/logs", status_code=202)
async def request_core_logs(
    node_uuid: UUID, body: Target, db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("nodes", "logs")),
    _: AdminDetails = Depends(require_permission("nodes", "read")),
):
    return await _queue(db, node_uuid, "logs", body)


@router.post("/{action}", status_code=202)
async def control_core(
    node_uuid: UUID, action: Literal["restart", "reset", "enable", "disable"], body: Target, db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("nodes", "update_core")),
    _: AdminDetails = Depends(require_permission("cores", "read")),
):
    return await _queue(db, node_uuid, action, body)


async def _assignments_stream(request, token):
    with subscribe(None, "assignments") as listener:
        yield _frame("assignments.changed", {})
        clock = asyncio.get_running_loop().time
        check = clock() + 60
        while True:
            changes = await listener.changes(15)
            if clock() >= check:
                if not await _authorized(request, token, "assignments"):
                    return
                check = clock() + 60
            yield _frame("keepalive" if changes == set() else "assignments.changed", {})


assignments_router = APIRouter()


@assignments_router.get("/assignments/stream", response_class=StreamingResponse,
                        dependencies=[Depends(require_permission("nodes", "read")), Depends(require_permission("cores", "read"))])
async def assignment_stream(request: Request, token: str | None = Depends(oauth2_scheme), db=Depends(get_db)):
    await db.close()
    return StreamingResponse(_assignments_stream(request, token), media_type="text/event-stream",
                             headers={"Cache-Control": "private, no-store, no-transform", "X-Accel-Buffering": "no"})


async def _progress_stream(request, token, node):
    with follow_progress(node) as queue:
        yield _frame("core.ready", {})
        clock = asyncio.get_running_loop().time
        check = clock() + 60
        while True:
            if clock() >= check:
                if not await _authorized(request, token, "update_core"):
                    return
                check = clock() + 60
            try:
                progress = await asyncio.wait_for(queue.get(), 15)
            except TimeoutError:
                yield _frame("keepalive", {})
            else:
                yield _frame("core.progress", progress)


@router.get("/progress/stream", response_class=StreamingResponse, dependencies=[
    Depends(require_permission("nodes", "read")), Depends(require_permission("nodes", "update_core")),
])
async def progress_stream(request: Request, node_uuid: UUID, token: str | None = Depends(oauth2_scheme), db=Depends(get_db)):
    await db.close()
    return StreamingResponse(_progress_stream(request, token, str(node_uuid)), media_type="text/event-stream",
                             headers={"Cache-Control": "private, no-store, no-transform", "X-Accel-Buffering": "no"})


@router.get("/{action}/{operation_id}")
async def command_receipt(
    node_uuid: UUID, action: Literal["install", "prepare", "restart", "reset", "logs", "enable", "disable"], operation_id: UUID,
    response: Response, db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("nodes", "read")),
):
    from app.operation.permissions import enforce_permission

    enforce_permission(admin, "nodes", "logs" if action == "logs" else "update_core")
    result = await runtime.lookup(db, str(node_uuid), action, str(operation_id))
    if not result:
        raise HTTPException(404, "Command unavailable")
    response.headers["Cache-Control"] = "private, no-store"
    return result
