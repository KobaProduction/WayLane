"""API key lifecycle. A store completes each write (and its transaction) before returning."""
from collections.abc import Callable
from datetime import datetime

from app.admin_access.domain.keys import Actor, Key, KeyFailure, Kind, NewKey, update_fields
from app.admin_access.ports import KeyStore


class Keys:
    def __init__(self, store: KeyStore, now: Callable[[], datetime]):
        self.store = store
        self.now = now

    async def _owned(self, actor: Actor, key_id: int) -> Key:
        key = await self.store.get(key_id)
        if key is None:
            raise KeyFailure(Kind.MISSING, "API key not found")
        actor.own(key.admin_id)
        return key

    async def _target(self, target_id: int) -> Actor:
        target = await self.store.target(target_id)
        if target is None:
            raise KeyFailure(Kind.MISSING, "Target admin not found")
        return target

    async def _unique(self, target_id: int, name: str, current: int | None = None) -> None:
        ids, _ = await self.store.query(target_id, {"offset": 0, "limit": 1, "name": name})
        if any(key_id != current for key_id in ids):
            raise KeyFailure(Kind.CONFLICT, "API key name already exists")

    async def create(self, actor: Actor, command: NewKey) -> int:
        if actor.id is None:
            raise KeyFailure(Kind.DENIED, "API key creation is not available for env admins")
        target_id = command.admin_id or actor.id
        actor.assign(actor.id, target_id)
        target = await self._target(target_id)
        actor.allow_inherit(command.inherit)
        if not command.inherit:
            actor.grant(command.permissions)
            target.grant(command.permissions)
        await self._unique(target_id, command.name)
        if command.expires is not None and command.expires <= self.now():
            raise KeyFailure(Kind.INVALID, "expire_date must be in the future")
        return await self.store.issue(target_id, command)

    async def modify(self, actor: Actor, key_id: int, fields: dict) -> None:
        key = await self._owned(actor, key_id)
        target_id = fields.get("admin_id") or key.admin_id
        actor.assign(key.admin_id, target_id)
        inherit_change = fields.get("inherit_permissions")
        inherit = key.inherit if inherit_change is None else inherit_change
        grants = fields.get("permissions")
        moved = target_id != key.admin_id
        check_custom = not inherit and (grants is not None or inherit_change is not None or moved)
        actor.allow_inherit(inherit)
        target = await self._target(target_id) if moved or check_custom else None
        name = fields.get("name") if fields.get("name") is not None else key.name
        if name != key.name or moved:
            await self._unique(target_id, name, key_id)
        if check_custom:
            effective = grants if grants is not None else self.store.stored_grants(key_id)
            actor.grant(effective)
            target.grant(effective)
        await self.store.change(key_id, update_fields(fields, inherit))

    async def rotate(self, actor: Actor, key_id: int) -> None:
        key = await self._owned(actor, key_id)
        if actor.custom_key_id is not None and key_id != actor.custom_key_id:
            actor.allow_inherit(key.inherit)
            actor.grant(self.store.stored_grants(key_id))
        await self.store.rotate(key_id)

    async def list(self, actor: Actor, filters: dict) -> tuple[list[int], int]:
        return await self.store.query(None if actor.owner else actor.id, filters)

    async def detail(self, actor: Actor, key_id: int) -> int:
        ids, _ = await self.list(actor, {"offset": 0, "limit": 1, "key_id": key_id})
        if not ids:
            raise KeyFailure(Kind.MISSING, "API key not found")
        return ids[0]

    async def delete(self, actor: Actor, key_id: int) -> None:
        key = await self._owned(actor, key_id)
        await self.store.remove([key.id])

    async def delete_many(self, actor: Actor, ids: list[int]) -> list[Key]:
        keys = await self.store.get_many(ids)
        if set(ids) - {key.id for key in keys}:
            raise KeyFailure(Kind.MISSING, "API key not found")
        for key in keys:
            actor.own(key.admin_id)
        await self.store.remove([key.id for key in keys])
        return keys
