from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from app.db import AsyncSession, editor_history, get_db
from app.db.models import CoreConfig, CoreType
from app.models.admin import AdminDetails
from app.models.core import (
    BulkCoreSelection,
    CoreCreate,
    CoreResponse,
    CoreResponseList,
    CoresSimpleResponse,
    RemoveCoresResponse,
)
from app.models.ordering import ReorderRequest
from app.models.reality_scan import RealityScanRequest, RealityScanResult
from app.operation import OperatorType
from app.operation.core import CoreOperation
from app.utils import responses

from .authentication import require_permission
from .dependencies import get_core_list_query, get_core_simple_list_query
from .node_xray_resources import queue_assigned_editor_cores
from .xray_assignment_receipts import read_receipt, receipt_key

core_operator = CoreOperation(operator_type=OperatorType.API)
router = APIRouter(tags=["Core"], prefix="/api/core", responses={401: responses._401, 403: responses._403})


@router.post("", response_model=CoreResponse, status_code=status.HTTP_201_CREATED)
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


@router.get("/{core_id}", response_model=CoreResponse)
async def get_core_config(
    core_id: int, _: AdminDetails = Depends(require_permission("cores", "read")), db: AsyncSession = Depends(get_db)
) -> dict:
    """Get a core configuration by its ID."""
    return await core_operator.get_validated_core_config(db, core_id)


@router.put("/{core_id}", response_model=CoreResponse)
async def modify_core_config(
    core_id: int,
    restart_nodes: bool,
    modified_core: CoreCreate,
    admin: AdminDetails = Depends(require_permission("cores", "update")),
    db: AsyncSession = Depends(get_db),
):
    """Update an existing core configuration."""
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


@router.get("s", response_model=CoreResponseList)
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


@router.get("s/history/{engine}/{identifier}")
async def editor_versions(
    engine: Literal["xray", "blazecore"], identifier: str,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "read")),
    __: AdminDetails = Depends(require_permission("cores", "update")),
):
    return await editor_history.versions(db, f"{engine}:{identifier}")


@router.get("s/history/{engine}/{identifier}/{revision}/draft")
async def editor_version_draft(
    engine: Literal["xray", "blazecore"], identifier: str, revision: int,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "read")),
    __: AdminDetails = Depends(require_permission("cores", "update")),
):
    archived = await editor_history.snapshot(db, f"{engine}:{identifier}", revision)
    if not archived:
        raise HTTPException(404, "Revision unavailable")
    if engine == "blazecore":
        # The encrypted graph never leaves the server. Preview resolves the selected revision.
        return {"name": archived["name"]}
    return archived


@router.post("s/history/{engine}/{identifier}/{revision}/restore")
async def restore_editor_version(
    engine: Literal["xray", "blazecore"], identifier: str, revision: int,
    expected_revision: int = Query(ge=1),
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("cores", "update")),
    _: AdminDetails = Depends(require_permission("cores", "read")),
):
    """Restore document content only. Keep current bindings and never deploy implicitly."""
    from app.core_configs_catalog import application, repository

    try:
        archived = await editor_history.snapshot(db, f"{engine}:{identifier}", revision)
        if not archived:
            raise HTTPException(404, "Revision unavailable")
        if engine == "xray":
            current = await db.get(CoreConfig, int(identifier))
            if current is None or current.type != CoreType.xray:
                raise HTTPException(409, "Only existing Xray documents can be restored here")
            result = await core_operator.modify_core(
                db, int(identifier), CoreCreate(**archived, type="xray", expected_revision=expected_revision), admin,
            )
            return {"revision": result.core.revision}
        row = await repository.saved_row(db, str(UUID(identifier)))
        if not row or row["revision"] != expected_revision:
            raise HTTPException(409, "Configuration changed")
        restored = await application.restore_editor_snapshot(db, row, archived)
        return {"revision": restored["revision"]}
    except (ValueError, IntegrityError, application.SavedConfigurationError) as exc:
        await db.rollback()
        raise HTTPException(409, "Revision incompatible with current configuration") from exc


@router.get("s/assignment-summary")
async def core_assignment_summary(
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "read")),
    __: AdminDetails = Depends(require_permission("cores", "read")),
):
    from app.db.models import node_agent_blazecore_profiles as blaze, node_agent_xray_desired as xray

    counts: dict[str, dict[str, int]] = {}
    for engine, source, status in (
        ("xray", xray.c.source_core_id, xray.c.runtime_status),
        ("blazecore", blaze.c.source_config_id, blaze.c.status),
    ):
        for identifier, state in await db.execute(select(source, status).where(source.is_not(None))):
            entry = counts.setdefault(f"{engine}:{identifier}", {})
            entry[state] = entry.get(state, 0) + 1
    return counts


@router.post("/{core_id}/assignments/{node_uuid}/apply")
async def apply_assigned_revision(
    core_id: int, node_uuid: UUID,
    expected_generation: int = Query(ge=1), expected_revision: int = Query(ge=1),
    operation_id: UUID | None = None,
    db: AsyncSession = Depends(get_db),
    actor: AdminDetails = Depends(require_permission("nodes", "update_core")),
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
    actor: AdminDetails = Depends(require_permission("nodes", "update_core")),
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
    queued = await queue_assigned_editor_cores(db, core_id, restart_only=False)
    return {"queued_nodes": queued, "status": "queued" if queued else "no_assigned_nodes"}


@router.post("/{core_id}/restart", status_code=status.HTTP_204_NO_CONTENT)
async def restart_core(
    core_id: int,
    admin: AdminDetails = Depends(require_permission("cores", "update")),
    db: AsyncSession = Depends(get_db),
):
    """Restart the Xray Core on approved autonomous Nodes using this profile."""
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
