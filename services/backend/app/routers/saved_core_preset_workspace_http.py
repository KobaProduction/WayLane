"""Read and validate a saved Core's preset workspace without applying changes."""

from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.base import get_db
from app.models.admin import AdminDetails
from app.routers.authentication import require_permission

router = APIRouter()


class PresetBindingAttachFields(BaseModel):
    model_config = ConfigDict(extra="forbid")
    block_id: UUID
    expected_block_revision: int = Field(strict=True, ge=1)
    pin: bool = True
    insertion_mode: Literal["append", "replace", "merge", "concat"] = "append"
    target_pointer: str | None = Field(default=None, max_length=256)


class PresetBindingAttachInput(PresetBindingAttachFields):
    expected_revision: int = Field(strict=True, ge=1)


@router.get("/{config_id}/preset-bindings")
async def list_blazecore_preset_bindings(
    config_id: UUID | Literal["new"], db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "read")),
):
    from app.core_catalog_bindings.adapters import list_saved_bindings
    from app.core_catalog_bindings.domain import BindingConflict

    try:
        return await list_saved_bindings(db, str(config_id))
    except BindingConflict as exc:
        raise HTTPException(404, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(409, "Protected native configuration is unavailable") from exc


@router.post("/{config_id}/preset-bindings/preview")
async def preview_blazecore_preset_binding(
    config_id: UUID, body: PresetBindingAttachInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "read")),
):
    from app.composable_presets.domain import CompositionError
    from app.core_catalog_bindings.adapters import preview_attach
    from app.core_catalog_bindings.domain import BindingConflict

    try:
        return await preview_attach(db, str(config_id), body.expected_revision,
                                    str(body.block_id), body.expected_block_revision,
                                    insertion_mode=body.insertion_mode, target_pointer=body.target_pointer)
    except BindingConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    except (ValueError, CompositionError) as exc:
        raise HTTPException(422, str(exc)) from exc
