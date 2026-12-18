"""Managed REALITY, VLESS encryption and routing presets for Xray cores."""

from dataclasses import asdict
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core_preset_management.adapters import SqlCorePresetBindingStore, SqlCorePresetCatalogStore
from app.core_preset_management.adapters.portable import create_pinned_projection
from app.core_preset_management.application import CorePresetBindings, CorePresetCatalog
from app.core_preset_management.domain import (
    SHARED_SOURCE_KEY,
    BindingRequest,
    CorePresetManagementError,
    PresetBindingConflict,
    PresetBindingNotFound,
    PresetCoreNotFound,
    PresetHasReferences,
    PresetInUseByNode,
    PresetNameConflict,
    PresetNotFound,
    PresetRevisionConflict,
    portable_routing_slot,
)
from app.core_runtime.adapters.registry import core_manager
from app.db import get_db
from app.db.core_presets import core_preset_bindings, core_presets
from app.db.models import CoreConfig, CoreType
from app.models.admin import AdminDetails

from .authentication import require_permission

router = APIRouter(prefix="/api/core-presets", tags=["Core Presets"])


class PresetInput(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    kind: str = Field(pattern="^(reality|vless|routing)$")
    data: dict
    expected_revision: int | None = Field(default=None, ge=1)


class PresetRenameInput(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    expected_revision: int = Field(ge=1)


class BindingInput(BaseModel):
    core_id: int = Field(gt=0)
    preset_id: str = Field(min_length=36, max_length=36)
    inbound_tag: str = Field(min_length=1, max_length=256)
    expected_core_revision: int | None = Field(default=None, strict=True, ge=1)


class ReusableProjectionInput(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    block_id: UUID
    expected_block_revision: int = Field(strict=True, ge=1)


class RealityManualInput(BaseModel):
    core_id: int = Field(gt=0)
    inbound_tag: str = Field(min_length=1, max_length=256)
    private_key: str = Field(min_length=40, max_length=80)


def _summary(row):
    return {
        "id": row["id"],
        "name": row["name"],
        "kind": row["kind"],
        "data": {key: value for key, value in row["public_data"].items() if key != SHARED_SOURCE_KEY},
        **({SHARED_SOURCE_KEY: row["public_data"][SHARED_SOURCE_KEY]} if SHARED_SOURCE_KEY in row["public_data"] else {}),
        "revision": row["revision"],
    }


def _preset_http_error(exc: CorePresetManagementError) -> HTTPException:
    if isinstance(exc, (PresetNotFound, PresetCoreNotFound, PresetBindingNotFound)):
        return HTTPException(404, str(exc))
    if isinstance(exc, (PresetBindingConflict, PresetHasReferences, PresetInUseByNode, PresetNameConflict, PresetRevisionConflict)):
        return HTTPException(409, str(exc))
    return HTTPException(422, str(exc))


async def _refresh_core(core, validated):
    # Call after commit: replace the in-memory/public projection and update
    # subscription metadata, without forcing a live node restart.
    await core_manager.update_core(core, validated)


def _preset_catalog(db: AsyncSession, payload: dict | None = None) -> CorePresetCatalog:
    return CorePresetCatalog(SqlCorePresetCatalogStore(db, _refresh_core, payload=payload))


@router.get("")
async def list_presets(
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "read")),
):
    rows = (await db.execute(select(core_presets).order_by(core_presets.c.kind, core_presets.c.name))).mappings().all()
    return [_summary(row) for row in rows]


@router.post("", status_code=201)
async def create_preset(
    body: PresetInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "create")),
):
    try:
        result = await _preset_catalog(db, body.data).create(body.name, body.kind)
    except CorePresetManagementError as exc:
        raise _preset_http_error(exc) from exc
    return asdict(result)


@router.patch("/{preset_id}/name")
async def rename_preset(
    preset_id: str,
    body: PresetRenameInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    """Rename only metadata; never decrypt or rotate the vault secret or mutate assigned Cores."""
    try:
        result = await _preset_catalog(db).rename(preset_id, body.name, body.expected_revision)
    except CorePresetManagementError as exc:
        raise _preset_http_error(exc) from exc
    return asdict(result)


@router.put("/{preset_id}")
async def replace_preset(
    preset_id: str,
    body: PresetInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    try:
        result = await _preset_catalog(db, body.data).replace(preset_id, body.name, body.kind, body.expected_revision)
    except CorePresetManagementError as exc:
        raise _preset_http_error(exc) from exc
    return asdict(result)


@router.delete("/{preset_id}", status_code=204)
async def delete_preset(
    preset_id: str,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "delete")),
):
    try:
        await _preset_catalog(db).delete(preset_id)
    except CorePresetManagementError as exc:
        raise _preset_http_error(exc) from exc


@router.get("/bindings")
async def list_core_bindings(
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "read")),
):
    rows = (
        (
            await db.execute(
                select(core_preset_bindings).order_by(
                    core_preset_bindings.c.core_id, core_preset_bindings.c.kind, core_preset_bindings.c.inbound_tag
                )
            )
        )
        .mappings()
        .all()
    )
    return [dict(row) for row in rows]


@router.post("/from-reusable", status_code=201)
async def create_xray_reusable_projection(
    body: ReusableProjectionInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "create")),
    __: AdminDetails = Depends(require_permission("cores", "read")),
):
    try:
        compiled = await create_pinned_projection(db, _refresh_core, body.name, str(body.block_id),
                                                  body.expected_block_revision)
        return _summary({"id": compiled.id, "name": compiled.name, "kind": compiled.kind,
                         "revision": compiled.revision, "public_data": compiled.data})
    except CorePresetManagementError as exc:
        raise _preset_http_error(exc) from exc


@router.post("/bindings/preview")
async def preview_preset_binding(
    body: BindingInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    service = CorePresetBindings(SqlCorePresetBindingStore(db, _refresh_core))
    try:
        return await service.preview(BindingRequest(body.core_id, body.preset_id, body.inbound_tag,
                                                    body.expected_core_revision))
    except CorePresetManagementError as exc:
        raise _preset_http_error(exc) from exc


@router.post("/bindings")
async def bind_preset(
    body: BindingInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    service = CorePresetBindings(SqlCorePresetBindingStore(db, _refresh_core))
    try:
        result = await service.bind(BindingRequest(body.core_id, body.preset_id, body.inbound_tag, body.expected_core_revision))
    except CorePresetManagementError as exc:
        raise _preset_http_error(exc) from exc
    return {**asdict(result), "requires_node_apply": True}


@router.post("/bindings/reality/manual")
async def unbind_reality_to_manual(
    body: RealityManualInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    """Remove a managed REALITY reference only with a valid replacement key.

    Active Node assignments remain fenced; the previously configured secret
    is never returned or decrypted for manual editing.
    """
    service = CorePresetBindings(SqlCorePresetBindingStore(db, _refresh_core, private_key=body.private_key))
    try:
        result = await service.make_reality_manual(body.core_id, body.inbound_tag)
    except CorePresetManagementError as exc:
        raise _preset_http_error(exc) from exc
    return {**asdict(result), "mode": "manual", "requires_node_apply": True}


@router.get("/targets")
async def core_targets(
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "read")),
):
    rows = (await db.execute(select(CoreConfig).order_by(CoreConfig.name))).scalars().all()
    return [_xray_target(core) for core in rows if core.type in (None, CoreType.xray, "xray")]


def _xray_target(core: CoreConfig) -> dict:
    return {
        "core_id": core.id,
        "core_name": core.name,
        "revision": core.revision,
        "portable_routing": portable_routing_slot(core.config),
        "inbounds": [
            {
                "tag": inbound.get("tag"),
                "protocol": inbound.get("protocol"),
                "security": (inbound.get("streamSettings") or {}).get("security"),
            }
            for inbound in core.config.get("inbounds", [])
            if inbound.get("tag")
        ],
    }
