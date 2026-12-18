"""Lifecycle operations; notifications and node dispatch follow a committed result."""
from app.admin_access.domain.roles import DisconnectStatus, Failure, Role, RoleFailure, RoleRefreshImpact
from app.admin_access.ports import RoleStore


class Roles:
    def __init__(self, store: RoleStore):
        self.store = store

    async def list(self, query: dict) -> tuple[list[int], int]:
        return await self.store.list(query)

    async def simple(self) -> list[tuple[int, str, bool]]:
        return await self.store.simple()

    async def get(self, role_id: int) -> Role:
        role = await self.store.lookup(role_id)
        if role is None:
            raise RoleFailure(Failure.MISSING, "Role not found")
        return role

    async def create(self, fields: dict) -> Role:
        return await self.store.create(fields)

    async def modify(self, role_id: int, fields: dict) -> tuple[Role, tuple[DisconnectStatus, ...]]:
        before = await self.store.lock_for_update(role_id)
        if before is None:
            raise RoleFailure(Failure.MISSING, "Role not found")
        before.allow_update()
        updated = await self.store.update(role_id, fields)
        changed = before.disconnect.changed(updated.disconnect)
        await self.store.commit_update(RoleRefreshImpact(role_id, changed) if changed else None)
        return updated, changed

    async def delete(self, role_id: int) -> Role:
        role = await self.get(role_id)
        role.allow_delete()
        role.require_unassigned(await self.store.assigned(role_id))
        await self.store.delete(role_id)
        return role
