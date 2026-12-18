"""Translate a request-scoped AsyncSession, SQL errors and response shapes."""
from contextlib import asynccontextmanager

from sqlalchemy.exc import IntegrityError

from app.admin_access.adapters.role_refresh_intents import stage_role_refresh
from app.admin_access.domain.roles import Failure, Policy, Role, RoleFailure, RoleRefreshImpact
from app.db.base import begin_immediate_if_sqlite
from app.db.crud import admin_role as db_roles
from app.models.admin_role import AdminRoleCreate, AdminRoleListQuery, AdminRoleModify, AdminRoleResponse


def snapshot(row) -> Role:
    return Role(row.id, row.name, row.is_owner, row.is_builtin,
                Policy(row.disconnect_users_when_limited, row.disconnect_users_when_disabled))


class SQLRoles:
    def __init__(self, db):
        self.db = db
        self.loaded = {}

    def view(self, role_id):
        return AdminRoleResponse.model_validate(self.loaded[role_id])

    def record(self, row):
        self.loaded[row.id] = row
        return snapshot(row)

    async def list(self, query):
        rows, total = await db_roles.get_roles(self.db, AdminRoleListQuery.model_validate(query))
        return [self.record(row).id for row in rows], total

    async def simple(self):
        return [(row[0], row[1], row[2]) for row in await db_roles.get_roles_simple(self.db)]

    async def lookup(self, role_id):
        row = await db_roles.get_role(self.db, role_id)
        if row is None:
            return None
        return self.record(row)

    async def lock_for_update(self, role_id: int) -> Role | None:
        await begin_immediate_if_sqlite(self.db)
        row = await db_roles.get_role(self.db, role_id, for_update=True)
        return self.record(row) if row is not None else None

    @asynccontextmanager
    async def unique_name(self):
        try:
            yield
        except IntegrityError as exc:
            await self.db.rollback()
            raise RoleFailure(Failure.CONFLICT, "Role with this name already exists") from exc

    async def create(self, fields):
        async with self.unique_name():
            row = await db_roles.create_role(self.db, AdminRoleCreate.model_validate(fields))
            await self.db.commit()
            await self.db.refresh(row)
        return self.record(row)

    async def update(self, role_id, fields):
        data = AdminRoleModify.model_validate(fields)
        async with self.unique_name():
            try:
                row = await db_roles.modify_role(self.db, self.loaded[role_id], data)
            except ValueError as exc:
                raise RoleFailure(Failure.PROTECTED, str(exc)) from exc
        return self.record(row)

    async def commit_update(self, impact: RoleRefreshImpact | None) -> None:
        async with self.unique_name():
            if impact is not None:
                await stage_role_refresh(self.db, impact)
            await self.db.commit()

    async def assigned(self, role_id):
        return await db_roles.count_admins_by_role(self.db, role_id)

    async def delete(self, role_id):
        try:
            await db_roles.delete_role(self.db, self.loaded[role_id])
            await self.db.commit()
        except ValueError as exc:
            raise RoleFailure(Failure.PROTECTED, str(exc)) from exc
