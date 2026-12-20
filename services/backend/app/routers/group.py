from contextlib import asynccontextmanager
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, status

from app.core_configs_catalog.adapters.inbound_options import shared_inbound_names
from app.db import AsyncSession, get_db
from app.group_catalog.adapters import (
    SqlGroupCommands,
    emit_group_creation,
    emit_group_modification,
    emit_group_removal,
    emit_group_status,
    group_subscription_page,
    read_groups,
    read_groups_simple,
    scoped_group_responses,
)
from app.group_catalog.application import GroupCommands, GroupEditing
from app.group_catalog.domain import (
    GroupAllocationError,
    GroupAssigned,
    GroupCountScope,
    GroupDetails,
    GroupDraft,
    GroupMemberScope,
    GroupMissing,
)
from app.models.admin import AdminDetails
from app.models.group import (
    BulkGroupsActionResponse,
    BulkGroupSelection,
    GroupCreate,
    GroupListQuery,
    GroupModify,
    GroupResponse,
    GroupSimpleListQuery,
    GroupsResponse,
    GroupsSimpleResponse,
    GroupSubscriptionPage,
    RemoveGroupsResponse,
)
from app.operation.permissions import PermissionDenied, apply_group_access, enforce_permission, is_scope_all
from app.subscription.adapters.delivery_runtime import sync_subscriptions
from app.system_monitoring.adapters import read_inbound_names
from app.utils import responses

from .authentication import require_permission
from .dependencies import get_group_list_query, get_group_simple_list_query
from .inbound_validation import require_runtime_inbounds

router = APIRouter(prefix="/api/group", tags=["Groups"], responses={401: responses._401, 403: responses._403})


@asynccontextmanager
async def _group_request(db: AsyncSession):
    try:
        yield
    except GroupMissing as exc:
        raise HTTPException(404, "Group not found") from exc
    except GroupAssigned as exc:
        await db.rollback()
        raise HTTPException(409, "Cannot delete group assigned to a Core-managed subscription") from exc
    except GroupAllocationError as exc:
        await db.rollback()
        raise HTTPException(400, str(exc)) from exc


@router.get("s/inbound-options", response_model=list[str])
async def group_inbound_options(
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("system", "read")),
):
    names = set(await read_inbound_names(db))
    return sorted(names | await shared_inbound_names(db))


def _group_editor(db: AsyncSession) -> GroupEditing:
    async def validate(tags):
        shared = await shared_inbound_names(db)
        await require_runtime_inbounds(tags, shared | set(await read_inbound_names(db)))

    return GroupEditing(SqlGroupCommands(db, sync_subscriptions), validate)


def _group_draft(group: GroupCreate | GroupModify) -> GroupDraft:
    return GroupDraft(group.name, group.inbound_tags, group.is_disabled)


def _may_read_group(admin: AdminDetails, group_id: int) -> bool:
    allowed = apply_group_access(admin, [group_id])
    return allowed is None or group_id in allowed


def _group_member_scope(admin: AdminDetails) -> GroupMemberScope:
    try:
        enforce_permission(admin, "subscriptions", "read")
    except PermissionDenied:
        return GroupMemberScope(GroupCountScope.unavailable)
    if is_scope_all(admin, "subscriptions", "read"):
        return GroupMemberScope(GroupCountScope.all)
    if admin.id is not None:
        return GroupMemberScope(GroupCountScope.own, admin.id)
    return GroupMemberScope(GroupCountScope.unavailable)


async def _group_response(db: AsyncSession, details: GroupDetails, admin: AdminDetails) -> GroupResponse:
    response, = await scoped_group_responses(db, [details], _group_member_scope(admin))
    return response


async def _bulk_group_status(
    db: AsyncSession, bulk: BulkGroupSelection, admin: AdminDetails, *, disabled: bool,
) -> BulkGroupsActionResponse:
    requested = list(bulk.ids)
    allowed = apply_group_access(admin, requested)
    store = SqlGroupCommands(db, sync_subscriptions)
    async with _group_request(db):
        changed = await GroupCommands(store).set_disabled(requested, allowed or [], is_disabled=disabled)
    for group in await scoped_group_responses(db, changed, _group_member_scope(admin)):
        emit_group_status(group, admin.username, disabled=disabled)
    return BulkGroupsActionResponse(groups=[entry.name for entry in changed], count=len(changed))


@router.post(
    "",
    response_model=GroupResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Create a new group",
    description="Creates a new group in the system. Only authorized administrators can create groups.",
)
async def create_group(
    new_group: GroupCreate,
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("groups", "create")),
):
    """
    Create a new group in the system.

    The group model has the following properties:
    - **name**: String (3-64 chars) containing only a-z and 0-9
    - **inbound_tags**: List of inbound tags that this group can access
    - **is_disabled**: Boolean flag to disable/enable the group

    Returns:
        GroupResponse: The created group data with additional fields:
            - **id**: Unique identifier for the group
            - **total_users**: Subscription count for the returned count_scope

    Raises:
        401: Unauthorized - If not authenticated
        403: Forbidden - If not authorized admin
    """
    details = await _group_editor(db).create(_group_draft(new_group))
    group = await _group_response(db, details, admin)
    emit_group_creation(group, admin.username)
    return group


@router.get(
    "s",
    response_model=GroupsResponse,
    summary="List all groups",
    description="Retrieves a paginated list of all groups in the system. Requires admin authentication.",
)
async def get_all_groups(
    query: Annotated[GroupListQuery, Depends(get_group_list_query)],
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("groups", "read")),
):
    """
    Retrieve a list of all groups with optional pagination.

    The response includes:
    - **groups**: List of GroupResponse objects containing:
        - **id**: Unique identifier
        - **name**: Group name
        - **inbound_tags**: List of allowed inbound tags
        - **is_disabled**: Group status
        - **total_users**: Subscription count for the returned count_scope
    - **total**: Total count of groups

    Returns:
        GroupsResponse: List of groups and total count

    Raises:
        401: Unauthorized - If not authenticated
    """
    query.ids = apply_group_access(admin, query.ids)
    return await read_groups(db, query, _group_member_scope(admin))


@router.get(
    "s/simple",
    response_model=GroupsSimpleResponse,
    summary="Get lightweight group list",
    description="Returns only id and name for groups. Optimized for dropdowns and autocomplete.",
)
async def get_groups_simple(
    query: Annotated[GroupSimpleListQuery, Depends(get_group_simple_list_query)],
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("groups", "read_simple")),
):
    """Get lightweight group list with only id and name"""
    query.ids = apply_group_access(admin, query.ids)
    return await read_groups_simple(db, query)


@router.get(
    "/{group_id}",
    response_model=GroupResponse,
    summary="Get group details",
    description="Retrieves detailed information about a specific group by its ID.",
    responses={404: responses._404},
)
async def get_group(
    group_id: int,
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("groups", "read")),
):
    """
    Get a specific group by its **ID**.

    The response includes:
    - **id**: Unique identifier
    - **name**: Group name (3-64 chars, a-z, 0-9)
    - **inbound_tags**: List of allowed inbound tags
    - **is_disabled**: Group status
    - **total_users**: Subscription count for the returned count_scope

    Returns:
        GroupResponse: The requested group data

    Raises:
        404: Not Found - If group doesn't exist
    """
    async with _group_request(db):
        details = await _group_editor(db).get(group_id, accessible=_may_read_group(admin, group_id))
    return await _group_response(db, details, admin)


@router.get(
    "/{group_id}/subscriptions", response_model=GroupSubscriptionPage,
    dependencies=[Depends(require_permission("subscriptions", "read"))],
)
async def group_subscriptions(
    group_id: int,
    assigned: bool = True,
    search: str = Query(default="", max_length=36, pattern=r"^[a-fA-F0-9-]*$"),
    offset: int = Query(default=0, ge=0),
    limit: int = Query(default=20, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("groups", "read")),
):
    async with _group_request(db):
        await _group_editor(db).get(group_id, accessible=_may_read_group(admin, group_id))
    audience = _group_member_scope(admin)
    if audience.scope is GroupCountScope.unavailable:
        raise HTTPException(403, "Permission denied: subscriptions.read")
    page = await group_subscription_page(
        db, group_id, owner_id=audience.owner_id, assigned=assigned, search=search, offset=offset, limit=limit,
    )
    return GroupSubscriptionPage(uuids=list(page.subscription_ids), total=page.total)


@router.put(
    "/{group_id}",
    response_model=GroupResponse,
    summary="Modify group",
    description="Updates an existing group's information. Only authorized administrators can modify groups.",
    responses={404: responses._404},
)
async def modify_group(
    group_id: int,
    modified_group: GroupModify,
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("groups", "update")),
):
    """
    Modify an existing group's information.

    The group model can be modified with:
    - **name**: String (3-64 chars) containing only a-z and 0-9
    - **inbound_tags**: List of inbound tags that this group can access
    - **is_disabled**: Boolean flag to disable/enable the group

    Returns:
        GroupResponse: The modified group data with additional fields:
            - **id**: Unique identifier for the group
            - **total_users**: Subscription count for the returned count_scope

    Raises:
        401: Unauthorized - If not authenticated
        403: Forbidden - If not authorized admin
        404: Not Found - If group doesn't exist
    """
    async with _group_request(db):
        details = await _group_editor(db).modify(
            group_id, _group_draft(modified_group), accessible=_may_read_group(admin, group_id)
        )
    group = await _group_response(db, details, admin)
    emit_group_modification(group, admin.username)
    return group


@router.delete(
    "/{group_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Remove group",
    description="Deletes a group from the system. Only authorized administrators can delete groups.",
    responses={404: responses._404},
)
async def remove_group(
    group_id: int,
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("groups", "delete")),
):
    """
    Remove a group by its **ID**.

    Returns:
        dict: Empty dictionary on successful deletion

    Raises:
        401: Unauthorized - If not authenticated
        403: Forbidden - If not authorized admin
        404: Not Found - If group doesn't exist
    """
    store = SqlGroupCommands(db, sync_subscriptions)
    async with _group_request(db):
        group = await GroupCommands(store).delete_one(group_id, accessible=_may_read_group(admin, group_id))
    emit_group_removal(group, admin.username)
    return {}


@router.post(
    "s/bulk/delete",
    response_model=RemoveGroupsResponse,
    responses={400: responses._400, 403: responses._403, 404: responses._404},
)
async def bulk_delete_groups(
    bulk_groups: BulkGroupSelection,
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("groups", "delete")),
):
    """Delete selected groups by ID."""
    requested = list(bulk_groups.ids)
    allowed = apply_group_access(admin, requested)
    store = SqlGroupCommands(db, sync_subscriptions)
    async with _group_request(db):
        groups = await GroupCommands(store).delete_selected(requested, allowed or [])
    for group in groups:
        emit_group_removal(group, admin.username)
    return RemoveGroupsResponse(groups=[group.name for group in groups], count=len(groups))


@router.post(
    "s/bulk/disable",
    response_model=BulkGroupsActionResponse,
    responses={400: responses._400, 403: responses._403, 404: responses._404},
)
async def bulk_disable_groups(
    bulk_groups: BulkGroupSelection,
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("groups", "update")),
):
    """Disable selected groups by ID."""
    return await _bulk_group_status(db, bulk_groups, admin, disabled=True)


@router.post(
    "s/bulk/enable",
    response_model=BulkGroupsActionResponse,
    responses={400: responses._400, 403: responses._403, 404: responses._404},
)
async def bulk_enable_groups(
    bulk_groups: BulkGroupSelection,
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("groups", "update")),
):
    """Enable selected groups by ID."""
    return await _bulk_group_status(db, bulk_groups, admin, disabled=False)
