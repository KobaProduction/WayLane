import asyncio
from contextlib import asynccontextmanager
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status

from app.admin_access.adapters.role_reconciliation import schedule_role_users_block_sync
from app.admin_access.adapters.roles import SQLRoles
from app.admin_access.application.roles import Roles
from app.admin_access.domain.roles import Failure, RoleFailure
from app.db import AsyncSession, get_db
from app.db.models import AdminStatus
from app.models.admin import AdminDetails
from app.models.admin_role import (
    AdminRoleCreate,
    AdminRoleListQuery,
    AdminRoleModify,
    AdminRoleResponse,
    AdminRoleSimple,
    AdminRolesResponse,
    AdminRolesSimpleResponse,
)
from app.notification_delivery.adapters import events as notification
from app.observability.adapters.logging import get_logger
from app.utils import responses

from .authentication import require_owner, require_permission
from .dependencies import get_admin_role_list_query

logger = get_logger("admin-role-operation")

router = APIRouter(
    tags=["Admin Roles"],
    prefix="/api/admin-role",
    responses={401: responses._401, 403: responses._403},
)


@router.get("s", response_model=AdminRolesResponse)
async def get_roles(
    query: Annotated[AdminRoleListQuery, Depends(get_admin_role_list_query)],
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("admin_roles", "read")),
):
    """List all roles."""
    return await _get_roles(db, query)


@router.get("s/simple", response_model=AdminRolesSimpleResponse)
async def get_roles_simple(
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("admin_roles", "read_simple")),
):
    """List all roles as lightweight id/name/is_owner tuples."""
    return await _get_roles_simple(db)


@router.get("/{role_id}", response_model=AdminRoleResponse, responses={404: responses._404})
async def get_role(
    role_id: int,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("admin_roles", "read")),
):
    """Get a role by ID."""
    return await _get_role(db, role_id)


@router.post(
    "",
    response_model=AdminRoleResponse,
    status_code=status.HTTP_201_CREATED,
    responses={409: responses._409},
)
async def create_role(
    data: AdminRoleCreate,
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_owner),
):
    """Create a new role. Owner only."""
    return await _create_role(db, data, admin)


@router.put(
    "/{role_id}",
    response_model=AdminRoleResponse,
    responses={403: responses._403, 404: responses._404, 409: responses._409},
)
async def modify_role(
    role_id: int,
    data: AdminRoleModify,
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_owner),
):
    """Modify a role. Owner only. Owner role cannot be modified."""
    return await _modify_role(db, role_id, data, admin)


@router.delete(
    "/{role_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    responses={403: responses._403, 404: responses._404, 409: responses._409},
)
async def delete_role(
    role_id: int,
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_owner),
):
    """Delete a role. Owner only. Built-in roles and in-use roles cannot be deleted."""
    await _delete_role(db, role_id, admin)
    return {}


async def _get_roles(db: AsyncSession, query: AdminRoleListQuery) -> AdminRolesResponse:
    """List all roles with optional search and pagination."""
    async with _lifecycle(db) as (roles, store):
        ids, total = await roles.list(query.model_dump())
        return AdminRolesResponse(roles=[store.view(role_id) for role_id in ids], total=total)

async def _get_roles_simple(db: AsyncSession) -> AdminRolesSimpleResponse:
    """List all roles as lightweight id/name/is_owner tuples."""
    async with _lifecycle(db) as (roles, _):
        rows = await roles.simple()
        return AdminRolesSimpleResponse(
            roles=[AdminRoleSimple(id=role_id, name=name, is_owner=owner) for role_id, name, owner in rows],
            total=len(rows),
        )

@asynccontextmanager
async def _lifecycle(db: AsyncSession):
    store = SQLRoles(db)
    try:
        yield Roles(store), store
    except RoleFailure as exc:
        codes = {Failure.MISSING: 404, Failure.PROTECTED: 403, Failure.CONFLICT: 409}
        raise HTTPException(status_code=codes[exc.kind], detail=str(exc)) from exc

async def _get_role(db: AsyncSession, role_id: int) -> AdminRoleResponse:
    async with _lifecycle(db) as (roles, store):
        role = await roles.get(role_id)
        return store.view(role.id)

async def _create_role(db: AsyncSession, data: AdminRoleCreate, admin: AdminDetails) -> AdminRoleResponse:
    async with _lifecycle(db) as (roles, store):
        role = await roles.create(data.model_dump(exclude_unset=True))
        response = store.view(role.id)
    logger.info(f'Role "{role.name}" created by admin "{admin.username}"')
    asyncio.create_task(notification.create_admin_role(response, admin.username))
    return response

async def _modify_role(
    db: AsyncSession, role_id: int, data: AdminRoleModify, admin: AdminDetails
) -> AdminRoleResponse:
    async with _lifecycle(db) as (roles, store):
        role, changed = await roles.modify(role_id, data.model_dump(exclude_unset=True))
        if changed:
            schedule_role_users_block_sync(role.id, [AdminStatus(status) for status in changed])
        response = store.view(role.id)
    logger.info(f'Role "{role.name}" modified by admin "{admin.username}"')
    asyncio.create_task(notification.modify_admin_role(response, admin.username))
    return response

async def _delete_role(db: AsyncSession, role_id: int, admin: AdminDetails) -> None:
    async with _lifecycle(db) as (roles, store):
        role = await roles.delete(role_id)
        response = store.view(role.id)
    logger.info(f'Role "{role.name}" deleted by admin "{admin.username}"')
    asyncio.create_task(notification.remove_admin_role(response, admin.username))
