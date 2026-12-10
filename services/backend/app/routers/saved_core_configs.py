"""Thin HTTP adapter for encrypted, named BlazeCore configuration documents."""

from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core_configs_catalog import application, repository
from app.core_configs_catalog.domain import configuration_name
from app.db.base import get_db
from app.models.admin import AdminDetails
from app.routers.authentication import require_permission

router = APIRouter(prefix="/api/core-configurations/blazecore", tags=["Core configurations"])


class CaptureInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    node_uuid: UUID
    name: str = Field(min_length=1, max_length=128)


class RenameInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=128)
    expected_revision: int = Field(strict=True, ge=1)


class ApplyInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    node_uuid: UUID
    expected_generation: int = Field(strict=True, ge=1)
    expected_profile_revision: int = Field(strict=True, ge=0)
    expected_config_revision: int = Field(strict=True, ge=1)


@router.get("")
async def list_blazecore_configs(
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "read")),
):
    items = await repository.list_saved(db)
    return {"items": items, "count": len(items)}


@router.post("/from-node", status_code=201)
async def capture_blazecore_config(
    body: CaptureInput, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "create")),
    __: AdminDetails = Depends(require_permission("nodes", "read")),
):
    try:
        return await application.capture_node_configuration(db, str(body.node_uuid), body.name)
    except IntegrityError:
        await db.rollback()
        raise HTTPException(409, "Configuration name already exists") from None
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc


@router.patch("/{config_id}")
async def rename_blazecore_config(
    config_id: UUID, body: RenameInput, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    try:
        name = configuration_name(body.name)
        changed = await repository.rename_saved(db, str(config_id), body.expected_revision, name)
    except IntegrityError:
        await db.rollback()
        raise HTTPException(409, "Configuration name already exists") from None
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    if not changed:
        raise HTTPException(409, "Saved configuration changed or was removed")
    return {"id": str(config_id), "name": name, "revision": body.expected_revision + 1}


@router.put("/{config_id}/assign")
async def assign_blazecore_config(
    config_id: UUID, body: ApplyInput, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "update_core")),
    __: AdminDetails = Depends(require_permission("cores", "read")),
):
    try:
        return await application.apply_saved_configuration(
            db, str(body.node_uuid), str(config_id),
            expected_generation=body.expected_generation,
            expected_profile_revision=body.expected_profile_revision,
            expected_config_revision=body.expected_config_revision,
        )
    except application.SavedConfigurationError as exc:
        raise HTTPException(409, str(exc)) from exc
