from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field, StrictBool
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from app.core_configs_catalog.adapters.archive import (
    archive_allowed,
    archived_document,
    archived_page,
    catalog_options,
    change_archive,
    set_host_visibility,
)
from app.core_configs_catalog.adapters.server_assignments import server_assignments
from app.core_editor_history import application as history_service
from app.core_editor_history.adapters import SQLRestoreTarget, SQLVersionHistory
from app.core_editor_history.domain import HistoryDocument, RestoreConflict, RevisionUnavailable
from app.core_mutation.adapters.command import CoreOperation
from app.core_preset_management.adapters.material import render_editor_config
from app.db import AsyncSession, get_db
from app.db.crud.core import get_unsupported_core_metadata
from app.host_rendering.adapters.inbounds import configuration_host_counts
from app.models.admin import AdminDetails
from app.models.core import (
    ArchivedCoreMetadata,
    ArchivedCoresResponse,
    BulkCoreSelection,
    CoreCreate,
    CoreResponse,
    CoreResponseList,
    CoresSimpleResponse,
    RemoveCoresResponse,
)
from app.models.ordering import ReorderRequest
from app.models.reality_scan import RealityScanRequest, RealityScanResult
from app.operator_context.adapters import OperatorType
from app.utils import responses
from app.xray_assignment_receipts.adapters import read_receipt, receipt_key

from .authentication import require_owner, require_permission
from .dependencies import get_core_list_query, get_core_simple_list_query
from .node_xray_resources import queue_assigned_editor_cores

core_operator = CoreOperation(operator_type=OperatorType.API)
router = APIRouter(tags=["Core"], prefix="/api/core", responses={401: responses._401, 403: responses._403})
_require_node_runtime_update = require_permission("nodes", "update_core")


@router.post(
    "", response_model=CoreResponse, status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(responses.prevent_credential_caching)],
)
async def create_core_config(
    new_core: CoreCreate,
    admin: AdminDetails = Depends(require_permission("cores", "create")),
    db: AsyncSession = Depends(get_db),
):
    """Create a new core configuration."""
    return await core_operator.create_core(db, new_core, admin)


@router.post("/reality-scan", response_model=RealityScanResult)
async def scan_reality_target(
    request: RealityScanRequest,
    _: AdminDetails = Depends(require_permission("cores", "read")),
):
    return await core_operator.scan_reality_target(request)


@router.put("s/order", status_code=status.HTTP_204_NO_CONTENT)
async def reorder_core_configs(
    payload: ReorderRequest,
    admin: AdminDetails = Depends(require_permission("cores", "update")),
    db: AsyncSession = Depends(get_db),
):
    """Persist the display order of core configurations."""
    await core_operator.reorder_cores(db, payload.ordered_ids, admin)


@router.get("/{core_id}", response_model=CoreResponse, dependencies=[Depends(responses.prevent_credential_caching)])
async def get_core_config(
    core_id: int, _: AdminDetails = Depends(require_permission("cores", "read")), db: AsyncSession = Depends(get_db)
) -> dict:
    """Get a core configuration by its ID."""
    return await core_operator.get_validated_core_config(db, core_id)


class XrayEditorPreview(BaseModel):
    config: dict = Field(repr=False)
    expected_revision: int | None = Field(default=None, ge=1, strict=True)


@router.post("/{core_id}/editor-document/preview", dependencies=[Depends(responses.prevent_credential_caching)])
async def preview_xray_document(
    core_id: int | Literal["new"], body: XrayEditorPreview, _: AdminDetails = Depends(require_owner),
    db: AsyncSession = Depends(get_db),
):
    if core_id != "new":
        core = await core_operator.get_validated_core_config(db, core_id)
        if core.revision != body.expected_revision:
            raise responses.document_revision_conflict()
    try:
        document = await render_editor_config(db, body.config, None if core_id == "new" else core_id)
    except (ValueError, KeyError, TypeError, AttributeError) as exc:
        raise HTTPException(422, "Unable to assemble the configuration") from exc
    return {"revision": body.expected_revision, "document": document}


@router.put("/{core_id}", response_model=CoreResponse, dependencies=[Depends(responses.prevent_credential_caching)])
async def modify_core_config(
    core_id: int,
    restart_nodes: bool,
    modified_core: CoreCreate,
    admin: AdminDetails = Depends(require_permission("cores", "update")),
    db: AsyncSession = Depends(get_db),
):
    """Update an existing core configuration."""
    if restart_nodes:
        await _require_node_runtime_update(admin)
    result = await core_operator.modify_core(db, core_id, modified_core, admin)

    if restart_nodes:
        # This explicit editor action now queues a new Xray generation on each
        # assigned autonomous Node. It never calls the old PasarGuard RPC.
        await queue_assigned_editor_cores(db, core_id, live_update=result.live_on_nodes)

    return result.core


@router.delete("/{core_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_core_config(
    core_id: int,
    restart_nodes: bool = False,
    admin: AdminDetails = Depends(require_permission("cores", "delete")),
    db: AsyncSession = Depends(get_db),
):
    """Delete an unassigned profile; assigned autonomous Nodes block deletion.

    The historical restart_nodes query is accepted but cannot restart a Node
    after its Core source has been deleted. Reassign the profile first.
    """
    await core_operator.delete_core(db, core_id, admin)
    return {}


@router.get("s", response_model=CoreResponseList, dependencies=[Depends(responses.prevent_credential_caching)])
async def get_all_cores(
    query=Depends(get_core_list_query),
    _: AdminDetails = Depends(require_permission("cores", "read")),
    db: AsyncSession = Depends(get_db),
):
    """Get a list of all core configurations."""
    return await core_operator.get_all_cores(db, query)


@router.get(
    "s/simple",
    response_model=CoresSimpleResponse,
    summary="Get lightweight core list",
    description="Returns only id and name for cores. Optimized for dropdowns and autocomplete.",
)
async def get_cores_simple(
    query=Depends(get_core_simple_list_query),
    _: AdminDetails = Depends(require_permission("cores", "read_simple")),
    db: AsyncSession = Depends(get_db),
):
    """Get lightweight core list with only id and name"""
    return await core_operator.get_cores_simple(db=db, query=query)


class CatalogArchiveChange(BaseModel):
    archived: StrictBool


@router.get("s/archive")
async def list_archived_configs(
    offset: int = Query(0, ge=0), limit: int = Query(100, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "read")),
):
    return await archived_page(db, offset, limit)


@router.get("s/archive/{engine}/{identifier}/document", dependencies=[Depends(responses.prevent_credential_caching)])
async def view_archived_config(
    engine: Literal["xray", "blazecore"], identifier: str,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "read")),
):
    try:
        document = await archived_document(db, engine, identifier)
    except (ValueError, KeyError, TypeError) as exc:
        raise HTTPException(409, detail="unavailable") from exc
    if document is None:
        raise HTTPException(404, detail="missing")
    return {"document": document}


@router.get("s/options/{engine}/{identifier}")
async def configuration_options(
    engine: Literal["xray", "blazecore"], identifier: str,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "read")),
):
    options = await catalog_options(db, engine, identifier)
    if options is None:
        raise HTTPException(404, detail="missing")
    return options


@router.get("s/archive/{engine}/{identifier}")
async def check_archive(
    engine: Literal["xray", "blazecore"], identifier: str,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "read")),
    __: AdminDetails = Depends(require_permission("cores", "update")),
):
    allowed = await archive_allowed(db, engine, identifier)
    if allowed is None:
        raise HTTPException(409, detail="unavailable")
    return {"allowed": allowed}


class HostVisibilityChange(BaseModel):
    show_in_hosts: StrictBool


@router.put("s/host-visibility/{engine}/{identifier}")
async def change_host_visibility(
    engine: Literal["xray", "blazecore"], identifier: str, body: HostVisibilityChange,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "read")),
    __: AdminDetails = Depends(require_permission("cores", "update")),
):
    if not await set_host_visibility(db, engine, identifier, body.show_in_hosts):
        raise HTTPException(409, detail="unavailable")
    return {"show_in_hosts": body.show_in_hosts}


@router.put("s/archive/{engine}/{identifier}")
async def set_archive(
    engine: Literal["xray", "blazecore"], identifier: str, body: CatalogArchiveChange,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "read")),
    __: AdminDetails = Depends(require_permission("cores", "update")),
):
    result = await change_archive(db, engine, identifier, body.archived)
    if result != "ok":
        raise HTTPException(404 if result == "missing" else 409, detail=result)
    return {"archived": body.archived}


@router.get("s/legacy", response_model=ArchivedCoresResponse)
async def get_legacy_core_metadata(
    offset: int = Query(0, ge=0),
    limit: int = Query(100, ge=1, le=200),
    _: AdminDetails = Depends(require_permission("cores", "read")),
    db: AsyncSession = Depends(get_db),
):
    rows, count = await get_unsupported_core_metadata(db, offset, limit)
    return ArchivedCoresResponse(cores=[ArchivedCoreMetadata(id=identifier, name=name, type=kind)
                                        for identifier, name, kind in rows], total=count)


@router.get("s/history/{engine}/{identifier}")
async def editor_versions(
    engine: Literal["xray", "blazecore"], identifier: str,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "read")),
    __: AdminDetails = Depends(require_permission("cores", "update")),
):
    return await history_service.version_list(SQLVersionHistory(db), HistoryDocument(engine, identifier))


@router.get(
    "s/history/{engine}/{identifier}/{revision}/draft",
    dependencies=[Depends(responses.prevent_credential_caching)],
)
async def editor_version_draft(
    engine: Literal["xray", "blazecore"], identifier: str, revision: int,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "read")),
    __: AdminDetails = Depends(require_permission("cores", "update")),
):
    try:
        return await history_service.version_draft(SQLVersionHistory(db), HistoryDocument(engine, identifier), revision)
    except RevisionUnavailable as exc:
        raise HTTPException(404, str(exc)) from exc


@router.post("s/history/{engine}/{identifier}/{revision}/restore")
async def restore_editor_version(
    engine: Literal["xray", "blazecore"], identifier: str, revision: int,
    expected_revision: int = Query(ge=1),
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("cores", "update")),
    _: AdminDetails = Depends(require_permission("cores", "read")),
):
    """Restore document content only. Keep current bindings and never deploy implicitly."""
    try:
        result = await history_service.restore_version(
            SQLRestoreTarget(db, core_operator.modify_core, admin), HistoryDocument(engine, identifier),
            revision, expected_revision,
        )
        return {"revision": result}
    except RevisionUnavailable as exc:
        raise HTTPException(404, str(exc)) from exc
    except RestoreConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    except (ValueError, IntegrityError) as exc:
        await db.rollback()
        raise HTTPException(409, "Revision incompatible with current configuration") from exc


@router.get("s/host-counts")
async def list_configuration_host_counts(
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("hosts", "read")),
    __: AdminDetails = Depends(require_permission("cores", "read")),
) -> dict[str, int]:
    return await configuration_host_counts(db)


@router.get("s/server-assignments")
async def list_server_assignments(
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "read")),
    __: AdminDetails = Depends(require_permission("cores", "read")),
):
    return {"assignments": await server_assignments(db)}


@router.get("s/assignment-summary")
async def core_assignment_summary(
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "read")),
    __: AdminDetails = Depends(require_permission("cores", "read")),
):
    from app.db.models import node_agent_blazecore_profiles as blaze, node_agent_xray_desired as xray

    counts: dict[str, dict[str, int]] = {}
    for engine, source, runtime_status in (
        ("xray", xray.c.source_core_id, xray.c.runtime_status),
        ("blazecore", blaze.c.source_config_id, blaze.c.status),
    ):
        for identifier, state in await db.execute(select(source, runtime_status).where(source.is_not(None))):
            entry = counts.setdefault(f"{engine}:{identifier}", {})
            entry[state] = entry.get(state, 0) + 1
    return counts


@router.post("/{core_id}/assignments/{node_uuid}/apply")
async def apply_assigned_revision(
    core_id: int, node_uuid: UUID,
    expected_generation: int = Query(ge=1), expected_revision: int = Query(ge=1),
    operation_id: UUID | None = None,
    db: AsyncSession = Depends(get_db),
    actor: AdminDetails = Depends(_require_node_runtime_update),
    __: AdminDetails = Depends(require_permission("cores", "read")),
    ___: AdminDetails = Depends(require_permission("nodes", "read")),
):
    try:
        count = await queue_assigned_editor_cores(
            db, core_id, target=(str(node_uuid), expected_generation, expected_revision),
            receipt_id=receipt_key(actor, operation_id, node_uuid, core_id, expected_revision, expected_generation)
            if operation_id is not None else None,
        )
    except ValueError as exc:
        await db.rollback()
        raise HTTPException(409, "Assignment changed or configuration is incompatible") from exc
    result = {"queued_nodes": count, "status": "queued"}
    if operation_id is not None:
        result["operation_id"] = str(operation_id)
    return result


@router.get("/{core_id}/assignments/{node_uuid}/apply/receipt")
async def targeted_xray_receipt(
    core_id: int, node_uuid: UUID, operation_id: UUID,
    expected_generation: int = Query(ge=1), expected_revision: int = Query(ge=1),
    db: AsyncSession = Depends(get_db),
    actor: AdminDetails = Depends(_require_node_runtime_update),
    _: AdminDetails = Depends(require_permission("cores", "read")),
    __: AdminDetails = Depends(require_permission("nodes", "read")),
):
    return await read_receipt(db, actor, operation_id, node_uuid, core_id, expected_revision, expected_generation)


@router.post("/{core_id}/apply")
async def apply_saved_core_to_assigned_nodes(
    core_id: int,
    admin: AdminDetails = Depends(require_permission("cores", "update")),
    db: AsyncSession = Depends(get_db),
):
    """Queue a saved public Core snapshot; a restart-only command reuses the old one."""
    await _require_node_runtime_update(admin)
    queued = await queue_assigned_editor_cores(db, core_id, restart_only=False)
    return {"queued_nodes": queued, "status": "queued" if queued else "no_assigned_nodes"}


@router.post("/{core_id}/restart", status_code=status.HTTP_204_NO_CONTENT)
async def restart_core(
    core_id: int,
    admin: AdminDetails = Depends(require_permission("cores", "update")),
    db: AsyncSession = Depends(get_db),
):
    """Restart the Xray Core on approved autonomous Nodes using this profile."""
    await _require_node_runtime_update(admin)
    await queue_assigned_editor_cores(db, core_id, restart_only=True)
    return {}


@router.post(
    "s/bulk/delete",
    response_model=RemoveCoresResponse,
    responses={400: responses._400, 403: responses._403, 404: responses._404},
)
async def bulk_delete_cores(
    bulk_cores: BulkCoreSelection,
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("cores", "delete")),
):
    """Delete selected unassigned Core Editor profiles by ID."""
    return await core_operator.bulk_remove_cores(db, bulk_cores, admin)
