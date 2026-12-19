"""Pick a release before assigning a configuration. Never accept arbitrary images or commands."""

from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.core_runtime.adapters import node_commands as runtime
from app.db.base import get_db
from app.models.admin import AdminDetails
from app.xray_release_catalog.adapters import catalog
from app.xray_release_catalog.domain import SelectionConflict

from .authentication import require_permission

router = APIRouter(tags=["Core runtime"], prefix="/nodes/{node_uuid}/runtime")


class Target(BaseModel):
    model_config = ConfigDict(extra="forbid")
    engine: Literal["xray", "blazecore"]
    expected_generation: int = Field(strict=True, ge=0, lt=2147483647)


class Install(Target):
    engine: Literal["xray"]
    release_id: str = Field(strict=True, pattern=r"^gh:[1-9][0-9]{0,15}$")
    catalog_revision: str = Field(strict=True, pattern=r"^[0-9a-f]{64}$")


async def _verified(body):
    try:
        chosen = await catalog.resolve(body.release_id, body.catalog_revision)
        return {"image": chosen.image, "version": chosen.version}
    except SelectionConflict as exc:
        raise HTTPException(409, {"code": str(exc)}) from exc


async def _queue(db, node, action, body, artifact=None):
    try:
        return await runtime.enqueue(db, str(node), body.engine, action, body.expected_generation, artifact)
    except runtime.Conflict as exc:
        raise HTTPException(409, {"code": str(exc)}) from exc


@router.post("/install", status_code=202)
async def install_core(
    node_uuid: UUID, body: Install, db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("nodes", "update_core")),
    _: AdminDetails = Depends(require_permission("cores", "read")),
):
    await db.rollback()
    return await _queue(db, node_uuid, "install", body, await _verified(body))


@router.post("/logs", status_code=202)
async def request_core_logs(
    node_uuid: UUID, body: Target, db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("nodes", "logs")),
    _: AdminDetails = Depends(require_permission("nodes", "read")),
):
    return await _queue(db, node_uuid, "logs", body)


@router.post("/{action}", status_code=202)
async def control_core(
    node_uuid: UUID, action: Literal["restart", "reset"], body: Target, db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("nodes", "update_core")),
    _: AdminDetails = Depends(require_permission("cores", "read")),
):
    return await _queue(db, node_uuid, action, body)


@router.get("/{action}/{operation_id}")
async def command_receipt(
    node_uuid: UUID, action: Literal["install", "restart", "reset", "logs"], operation_id: UUID,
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
