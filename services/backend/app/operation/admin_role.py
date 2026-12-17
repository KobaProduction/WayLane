import asyncio
from contextlib import asynccontextmanager

from app import notification
from app.admin_access.adapters.roles import SQLRoles
from app.admin_access.application.roles import Roles
from app.admin_access.domain.roles import Failure, RoleFailure
from app.db import AsyncSession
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
from app.operation import BaseOperation
from app.operation.admin_sync import schedule_role_users_block_sync
from app.utils.logger import get_logger

logger = get_logger("admin-role-operation")


class AdminRoleOperation(BaseOperation):
    async def get_roles(self, db: AsyncSession, query: AdminRoleListQuery) -> AdminRolesResponse:
        """List all roles with optional search and pagination."""
        async with self._lifecycle(db) as (roles, store):
            ids, total = await roles.list(query.model_dump())
            return AdminRolesResponse(roles=[store.view(role_id) for role_id in ids], total=total)

    async def get_roles_simple(self, db: AsyncSession) -> AdminRolesSimpleResponse:
        """List all roles as lightweight id/name/is_owner tuples."""
        async with self._lifecycle(db) as (roles, _):
            rows = await roles.simple()
            return AdminRolesSimpleResponse(
                roles=[AdminRoleSimple(id=role_id, name=name, is_owner=owner) for role_id, name, owner in rows],
                total=len(rows),
            )

    @asynccontextmanager
    async def _lifecycle(self, db: AsyncSession):
        store = SQLRoles(db)
        try:
            yield Roles(store), store
        except RoleFailure as exc:
            codes = {Failure.MISSING: 404, Failure.PROTECTED: 403, Failure.CONFLICT: 409}
            await self.raise_error(message=str(exc), code=codes[exc.kind])

    async def get_role(self, db: AsyncSession, role_id: int) -> AdminRoleResponse:
        async with self._lifecycle(db) as (roles, store):
            role = await roles.get(role_id)
            return store.view(role.id)

    async def create_role(self, db: AsyncSession, data: AdminRoleCreate, admin: AdminDetails) -> AdminRoleResponse:
        async with self._lifecycle(db) as (roles, store):
            role = await roles.create(data.model_dump(exclude_unset=True))
            response = store.view(role.id)
        logger.info(f'Role "{role.name}" created by admin "{admin.username}"')
        asyncio.create_task(notification.create_admin_role(response, admin.username))
        return response

    async def modify_role(
        self, db: AsyncSession, role_id: int, data: AdminRoleModify, admin: AdminDetails
    ) -> AdminRoleResponse:
        async with self._lifecycle(db) as (roles, store):
            role, changed = await roles.modify(role_id, data.model_dump(exclude_unset=True))
            if changed:
                schedule_role_users_block_sync(role.id, [AdminStatus(status) for status in changed])
            response = store.view(role.id)
        logger.info(f'Role "{role.name}" modified by admin "{admin.username}"')
        asyncio.create_task(notification.modify_admin_role(response, admin.username))
        return response

    async def delete_role(self, db: AsyncSession, role_id: int, admin: AdminDetails) -> None:
        async with self._lifecycle(db) as (roles, store):
            role = await roles.delete(role_id)
            response = store.view(role.id)
        logger.info(f'Role "{role.name}" deleted by admin "{admin.username}"')
        asyncio.create_task(notification.remove_admin_role(response, admin.username))
