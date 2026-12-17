from contextlib import asynccontextmanager
from datetime import UTC, datetime

from fastapi import APIRouter, Depends, HTTPException, status
from starlette.responses import Response

from app.admin_access.adapters.keys import SQLKeys, principal
from app.admin_access.application.keys import Keys
from app.admin_access.domain.keys import KeyFailure, Kind, NewKey
from app.db import AsyncSession, get_db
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
from app.routers.dependencies import get_api_key_list_query
from app.utils import responses

from .authentication import require_permission

router = APIRouter(
    tags=["API Keys"],
    prefix="/api/api_key",
    responses={401: responses._401, 403: responses._403},
)



@router.post(
    "",
    response_model=APIKeyCreateResponse,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(responses.prevent_credential_caching)],
    responses={409: responses._409},
)
async def create_api_key(
    model: APIKeyCreate,
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("api_keys", "create")),
):
    return await _create_api_key(db, admin=admin, model=model)


@router.get("s", response_model=APIKeysResponse)
async def list_api_keys(
    query: APIKeysQuery = Depends(get_api_key_list_query),
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("api_keys", "read")),
):
    return await _list_api_keys(db, admin=admin, query=query)


@router.post(
    "s/bulk/delete",
    response_model=RemoveAPIKeysResponse,
    responses={400: responses._400, 403: responses._403, 404: responses._404},
)
async def bulk_delete_api_keys(
    bulk_api_keys: BulkAPIKeySelection,
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("api_keys", "delete")),
):
    return await _bulk_delete_api_keys(db, admin=admin, bulk_api_keys=bulk_api_keys)


@router.patch("/{key_id}", response_model=APIKeyResponse, responses={404: responses._404, 409: responses._409})
async def modify_api_key(
    key_id: int,
    model: APIKeyUpdate,
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("api_keys", "update")),
):
    return await _modify_api_key(db, admin=admin, key_id=key_id, model=model)


@router.get("/{key_id}", response_model=APIKeyResponse, responses={404: responses._404})
async def get_api_key(
    key_id: int,
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("api_keys", "read")),
):
    return await _get_api_key(db, admin=admin, key_id=key_id)


@router.post(
    "/{key_id}/revoke", response_model=APIKeyCreateResponse, responses={404: responses._404},
    dependencies=[Depends(responses.prevent_credential_caching)],
)
async def revoke_api_key(
    key_id: int,
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("api_keys", "delete")),
    _: AdminDetails = Depends(require_permission("api_keys", "create")),
):
    """Rotate a credential without changing its enabled state."""
    return await _revoke_api_key(db, admin=admin, key_id=key_id)


@router.delete("/{key_id}", status_code=status.HTTP_204_NO_CONTENT, responses={404: responses._404})
async def remove_api_key(
    key_id: int,
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("api_keys", "delete")),
):
    await _delete_api_key(db, admin=admin, key_id=key_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@asynccontextmanager
async def _lifecycle(db: AsyncSession, admin: AdminDetails):
    store = SQLKeys(db, admin)
    try:
        yield Keys(store, lambda: datetime.now(UTC)), principal(admin), store
    except KeyFailure as exc:
        codes = {Kind.MISSING: 404, Kind.DENIED: 403, Kind.CONFLICT: 409, Kind.INVALID: 422}
        raise HTTPException(status_code=codes[exc.kind], detail=str(exc)) from exc

async def _create_api_key(
    db: AsyncSession, *, admin: AdminDetails, model: APIKeyCreate
) -> APIKeyCreateResponse:
    async with _lifecycle(db, admin) as (keys, actor, store):
        command = NewKey(model.name, model.note, model.admin_id, model.inherit_permissions,
                         model.permissions.model_dump(exclude_none=True), model.expire_date)
        return store.issued(await keys.create(actor, command))

async def _list_api_keys(db: AsyncSession, *, admin: AdminDetails, query: APIKeysQuery) -> APIKeysResponse:
    async with _lifecycle(db, admin) as (keys, actor, store):
        ids, total = await keys.list(actor, query.model_dump())
        return APIKeysResponse(api_keys=[store.view(key_id) for key_id in ids], total=total)

async def _modify_api_key(
    db: AsyncSession, *, admin: AdminDetails, key_id: int, model: APIKeyUpdate
) -> APIKeyResponse:
    async with _lifecycle(db, admin) as (keys, actor, store):
        fields = model.model_dump(exclude_unset=True)
        if model.permissions is not None:
            fields["permissions"] = model.permissions.model_dump(exclude_none=True)
        await keys.modify(actor, key_id, fields)
        return store.view(key_id)

async def _revoke_api_key(db: AsyncSession, *, admin: AdminDetails, key_id: int) -> APIKeyCreateResponse:
    async with _lifecycle(db, admin) as (keys, actor, store):
        await keys.rotate(actor, key_id)
        return store.issued(key_id)

async def _get_api_key(db: AsyncSession, *, admin: AdminDetails, key_id: int) -> APIKeyResponse:
    async with _lifecycle(db, admin) as (keys, actor, store):
        return store.view(await keys.detail(actor, key_id))

async def _delete_api_key(db: AsyncSession, *, admin: AdminDetails, key_id: int) -> None:
    async with _lifecycle(db, admin) as (keys, actor, _):
        await keys.delete(actor, key_id)

async def _bulk_delete_api_keys(
    db: AsyncSession, *, admin: AdminDetails, bulk_api_keys: BulkAPIKeySelection
) -> RemoveAPIKeysResponse:
    async with _lifecycle(db, admin) as (keys, actor, _):
        rows = await keys.delete_many(actor, list(bulk_api_keys.ids))
        return RemoveAPIKeysResponse(api_keys=[row.name for row in rows], count=len(rows))
