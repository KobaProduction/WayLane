"""Public API/CLI facade for the administrator API-key lifecycle."""
from contextlib import asynccontextmanager
from datetime import UTC, datetime

from app.admin_access.adapters.keys import SQLKeys, principal
from app.admin_access.application.keys import Keys
from app.admin_access.domain.keys import KeyFailure, Kind, NewKey
from app.db import AsyncSession
from app.models.admin import AdminDetails
from app.models.api_key import (
    APIKeyCreate,
    APIKeyCreateResponse,
    APIKeyResponse,
    APIKeysQuery,
    APIKeysResponse,
    APIKeyUpdate,
    BulkAPIKeySelection,
    RemoveAPIKeysResponse,
)
from app.operation import BaseOperation


class APIKeyOperation(BaseOperation):
    @asynccontextmanager
    async def _lifecycle(self, db: AsyncSession, admin: AdminDetails):
        store = SQLKeys(db, admin)
        try:
            yield Keys(store, lambda: datetime.now(UTC)), principal(admin), store
        except KeyFailure as exc:
            codes = {Kind.MISSING: 404, Kind.DENIED: 403, Kind.CONFLICT: 409, Kind.INVALID: 422}
            await self.raise_error(message=str(exc), code=codes[exc.kind])

    async def create_api_key(
        self, db: AsyncSession, *, admin: AdminDetails, model: APIKeyCreate
    ) -> APIKeyCreateResponse:
        async with self._lifecycle(db, admin) as (keys, actor, store):
            command = NewKey(model.name, model.note, model.admin_id, model.inherit_permissions,
                             model.permissions.model_dump(exclude_none=True), model.expire_date)
            return store.issued(await keys.create(actor, command))

    async def list_api_keys(self, db: AsyncSession, *, admin: AdminDetails, query: APIKeysQuery) -> APIKeysResponse:
        async with self._lifecycle(db, admin) as (keys, actor, store):
            ids, total = await keys.list(actor, query.model_dump())
            return APIKeysResponse(api_keys=[store.view(key_id) for key_id in ids], total=total)

    async def modify_api_key(
        self, db: AsyncSession, *, admin: AdminDetails, key_id: int, model: APIKeyUpdate
    ) -> APIKeyResponse:
        async with self._lifecycle(db, admin) as (keys, actor, store):
            fields = model.model_dump(exclude_unset=True)
            if model.permissions is not None:
                fields["permissions"] = model.permissions.model_dump(exclude_none=True)
            await keys.modify(actor, key_id, fields)
            return store.view(key_id)

    async def revoke_api_key(self, db: AsyncSession, *, admin: AdminDetails, key_id: int) -> APIKeyCreateResponse:
        async with self._lifecycle(db, admin) as (keys, actor, store):
            await keys.rotate(actor, key_id)
            return store.issued(key_id)

    async def get_api_key(self, db: AsyncSession, *, admin: AdminDetails, key_id: int) -> APIKeyResponse:
        async with self._lifecycle(db, admin) as (keys, actor, store):
            return store.view(await keys.detail(actor, key_id))

    async def delete_api_key(self, db: AsyncSession, *, admin: AdminDetails, key_id: int) -> None:
        async with self._lifecycle(db, admin) as (keys, actor, _):
            await keys.delete(actor, key_id)

    async def bulk_delete_api_keys(
        self, db: AsyncSession, *, admin: AdminDetails, bulk_api_keys: BulkAPIKeySelection
    ) -> RemoveAPIKeysResponse:
        async with self._lifecycle(db, admin) as (keys, actor, _):
            rows = await keys.delete_many(actor, list(bulk_api_keys.ids))
            return RemoveAPIKeysResponse(api_keys=[row.name for row in rows], count=len(rows))
