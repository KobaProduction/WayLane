from contextlib import asynccontextmanager
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, ConfigDict, Field

from app.db import AsyncSession, get_db
from app.host_catalog.adapters import (
    HostInputSnapshot,
    RuntimeHostWrites,
    SqlHostDeletion,
    SqlHostEditing,
    SqlHostPriorityOrder,
    SqlHostStatus,
    draft_from_input,
    read_host,
    read_hosts,
)
from app.host_catalog.application import HostDeletion, HostEditing, HostStatusChanges, change_host_order
from app.host_catalog.domain import (
    DownloadHostMissing,
    EmptyHostSelection,
    HostEditRejected,
    HostMissing,
    HostOrderConflict,
    HostStillReferenced,
)
from app.host_rendering.adapters.inbounds import host_inbounds
from app.models.admin import AdminDetails
from app.models.host import BaseHost, BulkHostsActionResponse, BulkHostSelection, CreateHost, RemoveHostsResponse
from app.utils import responses

from .authentication import require_permission
from .dependencies import get_host_list_query
from .inbound_validation import require_runtime_inbounds

router = APIRouter(tags=["Host"], prefix="/api/host", responses={401: responses._401, 403: responses._403})


@asynccontextmanager
async def _host_request(db: AsyncSession):
    try:
        yield
    except HostMissing as exc:
        await db.rollback()
        raise HTTPException(404, "Host not found") from exc
    except HostOrderConflict as exc:
        await db.rollback()
        raise HTTPException(409, "Host order changed; refresh the host catalog") from exc
    except EmptyHostSelection as exc:
        raise HTTPException(400, "Host selection cannot be empty") from exc
    except (DownloadHostMissing, HostEditRejected, HostStillReferenced) as exc:
        await db.rollback()
        raise HTTPException(_host_write_status(exc), str(exc)) from exc


def _host_write_status(exc: DownloadHostMissing | HostEditRejected | HostStillReferenced) -> int:
    if isinstance(exc, DownloadHostMissing):
        return 404
    return 409 if isinstance(exc, HostStillReferenced) else 400


def _host_editor(db: AsyncSession, admin: AdminDetails) -> tuple[HostEditing[HostInputSnapshot], RuntimeHostWrites]:
    async def validate(tags):
        if tags:
            await require_runtime_inbounds(tags, set(await host_inbounds(db)))

    store = SqlHostEditing(db, validate)
    effects = RuntimeHostWrites(db, admin.username, store.row_for_effects)
    return HostEditing(store, effects), effects


def _host_deletion(db: AsyncSession, admin: AdminDetails) -> HostDeletion:
    store = SqlHostDeletion(db)
    return HostDeletion(store, RuntimeHostWrites(db, admin.username, lambda host_id: store.rows[host_id]))


async def _bulk_host_status(
    db: AsyncSession, bulk: BulkHostSelection, admin: AdminDetails, *, disabled: bool
) -> BulkHostsActionResponse:
    store = SqlHostStatus(db)
    effects = RuntimeHostWrites(db, admin.username, lambda host_id: store.rows[host_id])
    async with _host_request(db):
        changed = await HostStatusChanges(store, effects).set_disabled(list(bulk.ids), is_disabled=disabled)
    return BulkHostsActionResponse(hosts=[str(host_id) for host_id in changed], count=len(changed))


@router.get("/{host_id}", response_model=BaseHost)
async def get_host(
    host_id: int, db: AsyncSession = Depends(get_db), _: AdminDetails = Depends(require_permission("hosts", "read"))
):
    """
    get host by **id**
    """
    view = await read_host(db, host_id)
    if view is None:
        raise HTTPException(404, "Host not found")
    return view


@router.get("s", response_model=list[BaseHost])
async def get_hosts(
    query=Depends(get_host_list_query),
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("hosts", "read")),
):
    """
    Get proxy hosts.
    """
    return await read_hosts(db, query)


@router.post("/", response_model=BaseHost, status_code=status.HTTP_201_CREATED)
async def create_host(
    new_host: CreateHost,
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("hosts", "create")),
):
    """
    create a new host

    **inbound_tag** must be available in one of the configured cores
    """
    editor, effects = _host_editor(db, admin)
    async with _host_request(db):
        host_id = await editor.create(draft_from_input(new_host))
    return effects.views[host_id]


@router.put("/{host_id}", response_model=BaseHost, responses={404: responses._404})
async def modify_host(
    host_id: int,
    modified_host: CreateHost,
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("hosts", "update")),
):
    """
    modify host by **id**

    **inbound_tag** must be available in one of the configured cores
    """
    editor, effects = _host_editor(db, admin)
    async with _host_request(db):
        await editor.modify(host_id, draft_from_input(modified_host))
    return effects.views[host_id]


@router.delete(
    "/{host_id}",
    responses={404: responses._404, 409: responses._409},
    status_code=status.HTTP_204_NO_CONTENT,
)
async def remove_host(
    host_id: int,
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("hosts", "update")),
):
    """
    remove host by **id**
    """
    async with _host_request(db):
        await _host_deletion(db, admin).delete_one(host_id)
    return {}


@router.put("s", response_model=list[BaseHost])
async def modify_hosts(
    modified_hosts: list[CreateHost],
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("hosts", "update")),
):
    """
    Modify proxy hosts and update the configuration.
    """
    editor, effects = _host_editor(db, admin)
    try:
        drafts = [draft_from_input(host) for host in modified_hosts]
    except Exception:
        await db.rollback()
        raise
    async with _host_request(db):
        await editor.modify_batch(drafts)
    return effects.batch_views()


class PrioritySnapshot(BaseModel):
    id: Annotated[int, Field(gt=0)]
    priority: int
    model_config = ConfigDict(extra="forbid")


class HostPriorityRequest(BaseModel):
    expected: list[PrioritySnapshot] = Field(min_length=1, max_length=1000)
    ordered: list[Annotated[int, Field(gt=0)]] = Field(min_length=1, max_length=1000)
    model_config = ConfigDict(extra="forbid")


@router.post("s/order", status_code=status.HTTP_204_NO_CONTENT, responses={409: responses._409})
async def reorder_hosts(
    request: HostPriorityRequest,
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("hosts", "update")),
):
    expected = {item.id: item.priority for item in request.expected}
    if len(expected) != len(request.expected):
        raise HTTPException(400, "Duplicate host IDs")
    store = SqlHostPriorityOrder(db)
    effects = RuntimeHostWrites(db, admin.username, store.rows.__getitem__)
    async with _host_request(db):
        await change_host_order(store, effects, expected, request.ordered)


@router.post(
    "s/bulk/delete",
    response_model=RemoveHostsResponse,
    responses={400: responses._400, 403: responses._403, 404: responses._404, 409: responses._409},
)
async def bulk_delete_hosts(
    bulk_hosts: BulkHostSelection,
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("hosts", "update")),
):
    """Delete selected hosts by ID."""
    async with _host_request(db):
        removed = await _host_deletion(db, admin).delete_selected(list(bulk_hosts.ids))
    return RemoveHostsResponse(hosts=[str(host.id) for host in removed], count=len(removed))


@router.post(
    "s/bulk/disable",
    response_model=BulkHostsActionResponse,
    responses={400: responses._400, 403: responses._403, 404: responses._404},
)
async def bulk_disable_hosts(
    bulk_hosts: BulkHostSelection,
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("hosts", "update")),
):
    """Disable selected hosts by ID."""
    return await _bulk_host_status(db, bulk_hosts, admin, disabled=True)


@router.post(
    "s/bulk/enable",
    response_model=BulkHostsActionResponse,
    responses={400: responses._400, 403: responses._403, 404: responses._404},
)
async def bulk_enable_hosts(
    bulk_hosts: BulkHostSelection,
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("hosts", "update")),
):
    """Enable selected hosts by ID."""
    return await _bulk_host_status(db, bulk_hosts, admin, disabled=False)
