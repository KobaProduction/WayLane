"""Thin HTTP adapter for encrypted, named BlazeCore configuration documents."""

from typing import Literal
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


class NewConfigInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=128)


class NewLocalProxyInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_revision: int = Field(strict=True, ge=1)
    name: str = Field(min_length=1, max_length=128)
    kind: Literal["mixed", "socks"]
    port: int = Field(strict=True, ge=1024, le=65535)
    username: str = Field(min_length=1, max_length=255)
    password: str = Field(min_length=1, max_length=255)


class UpdateLocalProxyInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_revision: int = Field(strict=True, ge=1)
    username: str | None = Field(default=None, max_length=255)
    password: str | None = Field(default=None, max_length=255)
    port: int | None = Field(default=None, strict=True, ge=1024, le=65535)


class NewManagedXhttpInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_revision: int = Field(strict=True, ge=1)
    name: str = Field(min_length=1, max_length=128)
    bind_host: str = Field(min_length=7, max_length=15)
    port: int = Field(strict=True, ge=1024, le=65535)
    path: str = Field(min_length=1, max_length=256)


class UpdateManagedXhttpInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_revision: int = Field(strict=True, ge=1)
    bind_host: str = Field(min_length=7, max_length=15)
    port: int = Field(strict=True, ge=1024, le=65535)
    path: str = Field(min_length=1, max_length=256)


class NativeEntriesAppendInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_revision: int = Field(strict=True, ge=1)
    entries: list[dict] = Field(min_length=1, max_length=3)


class NativeGroupPolicyInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_revision: int = Field(strict=True, ge=1)
    strategy: Literal["round-robin", "selector"]
    default: str | None = Field(default=None, max_length=128)


class NativeEntryReplaceInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_revision: int = Field(strict=True, ge=1)
    entry: dict


class NativeRouteLinkInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_revision: int = Field(strict=True, ge=1)
    mode: Literal["direct", "group"]
    group_name: str | None = Field(default=None, max_length=128)


class CopyInput(BaseModel):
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


@router.post("", status_code=201)
async def create_blazecore_config(
    body: NewConfigInput, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "create")),
):
    try:
        return await application.create_saved_configuration(db, body.name)
    except IntegrityError:
        await db.rollback()
        raise HTTPException(409, "Configuration name already exists") from None
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.get("/{config_id}")
async def get_blazecore_config(
    config_id: UUID, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "read")),
):
    """Resolve a direct document URL without exposing protected native entries."""
    row = await repository.saved_row(db, str(config_id))
    if row is None:
        raise HTTPException(404, "Saved BlazeCore configuration was not found")
    return repository.metadata(row)


@router.get("/{config_id}/local-proxies")
async def list_blazecore_local_proxies(
    config_id: UUID, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    try:
        return await application.list_local_proxy_editor(db, str(config_id))
    except application.SavedConfigurationError as exc:
        raise HTTPException(404, str(exc)) from exc


@router.post("/{config_id}/local-proxies")
async def create_blazecore_local_proxy(
    config_id: UUID, body: NewLocalProxyInput, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    try:
        return await application.add_local_proxy(db, str(config_id), body.expected_revision,
            body.name, body.kind, body.port, body.username, body.password)
    except application.SavedConfigurationError as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.patch("/{config_id}/local-proxies/{entry_name}")
async def patch_blazecore_local_proxy(
    config_id: UUID, entry_name: str, body: UpdateLocalProxyInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    try:
        return await application.update_local_proxy(db, str(config_id), body.expected_revision,
            entry_name, body.username, body.password, body.port)
    except application.SavedConfigurationError as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.get("/{config_id}/xhttp-listeners")
async def list_saved_managed_xhttp(
    config_id: UUID, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    try:
        return await application.list_managed_xhttp_editor(db, str(config_id))
    except application.SavedConfigurationError as exc:
        raise HTTPException(404, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(409, "Protected native configuration is unavailable") from exc


@router.post("/{config_id}/xhttp-listeners", status_code=201)
async def create_saved_managed_xhttp(
    config_id: UUID, body: NewManagedXhttpInput, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    try:
        return await application.add_managed_xhttp(
            db, str(config_id), body.expected_revision, body.name,
            body.bind_host, body.port, body.path,
        )
    except application.SavedConfigurationError as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.patch("/{config_id}/xhttp-listeners/{entry_name}")
async def patch_saved_managed_xhttp(
    config_id: UUID, entry_name: str, body: UpdateManagedXhttpInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    try:
        return await application.update_managed_xhttp(
            db, str(config_id), body.expected_revision, entry_name,
            body.bind_host, body.port, body.path,
        )
    except application.SavedConfigurationError as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.put("/{config_id}/native-entries/{kind}/{entry_name}")
async def replace_blazecore_native_entry(
    config_id: UUID, kind: Literal["listener", "group"], entry_name: str,
    body: NativeEntryReplaceInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    """Explicit replacement of one sealed native entry; existing secrets are not projected."""
    try:
        return await application.replace_saved_native_entry(
            db, str(config_id), body.expected_revision, kind, entry_name, body.entry,
        )
    except application.SavedConfigurationError as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.patch("/{config_id}/egress-groups/{group_name}/policy")
async def patch_blazecore_egress_policy(
    config_id: UUID, group_name: str, body: NativeGroupPolicyInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    try:
        return await application.update_saved_native_group_policy(
            db, str(config_id), body.expected_revision, group_name,
            body.strategy, body.default,
        )
    except application.SavedConfigurationError as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.post("/{config_id}/native-entries", status_code=201)
async def append_blazecore_native_entries(
    config_id: UUID, body: NativeEntriesAppendInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    """Append only; original encrypted credentials and published endpoints survive."""
    try:
        return await application.append_saved_native_entries(
            db, str(config_id), body.expected_revision, body.entries,
        )
    except application.SavedConfigurationError as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.get("/{config_id}/routing-links")
async def list_blazecore_routing_links(
    config_id: UUID, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "read")),
):
    try:
        return await application.list_saved_native_routes(db, str(config_id))
    except application.SavedConfigurationError as exc:
        raise HTTPException(404, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(409, "Protected native routing graph is unavailable") from exc


@router.patch("/{config_id}/routing-links/{inbound_name}")
async def patch_blazecore_routing_link(
    config_id: UUID, inbound_name: str, body: NativeRouteLinkInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    try:
        return await application.update_saved_native_route(
            db, str(config_id), body.expected_revision, inbound_name, body.mode, body.group_name,
        )
    except application.SavedConfigurationError as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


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


@router.post("/{config_id}/copy", status_code=201)
async def copy_blazecore_config(
    config_id: UUID, body: CopyInput, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "create")),
    __: AdminDetails = Depends(require_permission("cores", "read")),
):
    try:
        return await application.duplicate_saved_configuration(
            db, str(config_id), body.expected_revision, body.name,
        )
    except IntegrityError:
        await db.rollback()
        raise HTTPException(409, "Configuration name already exists") from None
    except application.SavedConfigurationError as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.get("/{config_id}/assignments")
async def blazecore_config_assignments(
    config_id: UUID, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "read")),
    __: AdminDetails = Depends(require_permission("nodes", "read")),
):
    if await repository.saved_row(db, str(config_id)) is None:
        raise HTTPException(404, "Saved BlazeCore configuration was not found")
    items = await repository.list_assignments(db, str(config_id))
    return {"items": items, "count": len(items)}


@router.delete("/{config_id}", status_code=204)
async def delete_blazecore_config(
    config_id: UUID, expected_revision: int,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "delete")),
):
    try:
        await application.remove_saved_configuration(db, str(config_id), expected_revision)
    except application.SavedConfigurationError as exc:
        raise HTTPException(409, str(exc)) from exc
