"""Write-only encrypted composable preset catalog and credential-free impact API."""

from typing import Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.composable_presets import adapters as application
from app.composable_presets.domain import CompositionError, PresetConflict
from app.composable_presets.domain.semantics import PORTABLE_SLOTS
from app.db import get_db
from app.models.admin import AdminDetails
from app.routers.authentication import require_permission

router = APIRouter(tags=["Composable Preset Blocks"], prefix="/api/composable-presets")


class NewBlock(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=120)
    engine: Literal["any", "xray", "blazecore", "wg"]
    kind: str = Field(pattern=r"^[a-z][a-z0-9._-]{0,62}$", max_length=63)
    schema_version: Literal[1] = 1
    document: Any


class ReplaceBlock(NewBlock):
    expected_revision: int = Field(strict=True, ge=1)


@router.get("")
async def list_reusable_blocks(
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "read")),
):
    try:
        return await application.list_public_blocks(db)
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc


@router.get("/capabilities")
async def list_reusable_block_capabilities(
    _: AdminDetails = Depends(require_permission("cores", "read")),
):
    """The Backend declares compatible saved-Core block kinds and JSON shapes.

    Other kinds may still be authored as nested dependencies, but are not
    advertised as directly bindable native listener/client-group fragments.
    """
    from app.core_configs_catalog.domain.preset_composition import NATIVE_BLOCK_KINDS

    shape = {"native.listener": "object", "native.egress": "object", "native.entries": "array"}
    return {"blazecore": [{"kind": kind, "shape": shape[kind]}
                           for kind in sorted(NATIVE_BLOCK_KINDS)],
            "blazecore_default_kind": "native.listener",
            "revision_model": "pinned-or-floating", "requires_manual_node_apply": True,
            "portable": [{"kind": kind, "engine": "any",
                          "blazecore": {"slot": slot, "shape": value_shape, "mode": mode,
                                        "revision_model": "pinned-or-floating"},
                          "xray": {"kind": kind.removeprefix("shared."), "revision_model": "pinned-only"}}
                         for kind, (slot, value_shape, mode) in PORTABLE_SLOTS.items()]}


@router.post("", status_code=201)
async def create_reusable_block(
    body: NewBlock, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "create")),
):
    if not body.name.strip():
        raise HTTPException(422, "Block name cannot be blank")
    try:
        return await application.create_block(db, name=body.name.strip(), kind=body.kind,
                                              engine=body.engine, document=body.document)
    except CompositionError as exc:
        raise HTTPException(422, str(exc)) from exc
    except IntegrityError:
        await db.rollback()
        raise HTTPException(409, "Block name already exists for this engine") from None


@router.post("/tls/{preset_id}/blazecore-pair")
async def prepare_blazecore_tls_pair(
    preset_id: UUID, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "create")),
):
    """Reusable TLS-to-native adapter with no certificate/private-key readback."""
    try:
        return await application.ensure_tls_pair_block(db, str(preset_id))
    except PresetConflict as exc:
        raise HTTPException(422, str(exc)) from exc
    except IntegrityError:
        await db.rollback()
        raise HTTPException(409, "TLS pair block identity is already owned") from None


@router.get("/tls/{preset_id}/impact")
async def tls_block_impact(
    preset_id: UUID, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "read")),
):
    if not await application.tls_resource_exists(db, str(preset_id)):
        raise HTTPException(404, "TLS resource does not exist")
    return await application.block_impact(db, kind="tls", identifier=str(preset_id))


@router.get("/{block_id}")
async def get_reusable_block(
    block_id: UUID, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "read")),
):
    row = await application.read_public_block(db, str(block_id))
    if row is None:
        raise HTTPException(404, "Reusable block does not exist")
    return row


@router.get("/{block_id}/impact")
async def reusable_block_impact(
    block_id: UUID, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "read")),
):
    if await application.read_public_block(db, str(block_id)) is None:
        raise HTTPException(404, "Reusable block does not exist")
    return await application.block_impact(db, kind="block", identifier=str(block_id))


@router.put("/{block_id}")
async def update_reusable_block(
    block_id: UUID, body: ReplaceBlock, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    if not body.name.strip():
        raise HTTPException(422, "Block name cannot be blank")
    try:
        return await application.replace_block(db, str(block_id), body.expected_revision,
                                               name=body.name.strip(), engine=body.engine,
                                               kind=body.kind, document=body.document)
    except PresetConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    except CompositionError as exc:
        raise HTTPException(422, str(exc)) from exc
    except IntegrityError:
        await db.rollback()
        raise HTTPException(409, "Block name already exists for this engine") from None


@router.delete("/{block_id}", status_code=204)
async def delete_reusable_block(
    block_id: UUID, expected_revision: int = Query(ge=1),
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "delete")),
):
    try:
        await application.remove_block(db, str(block_id), expected_revision)
    except PresetConflict as exc:
        raise HTTPException(409, str(exc)) from exc
