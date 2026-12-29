"""SSE invalidations for the subscription catalog. The normal read API owns the data."""

import asyncio
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import StreamingResponse

from app.db.base import SessionLocal, get_db
from app.db.crud.admin import directory_username
from app.models.admin import AdminDetails
from app.nats.subscription_traffic import subscribe
from app.operation.permissions import is_scope_all

from .authentication import oauth2_scheme, require_permission, require_permission_for_request
from .dependencies.subscription_owner import catalog_owner

router = APIRouter()
_KEEPALIVE = 15
_REAUTHORIZE = 60
_COALESCE = 1


async def _scope(db, admin: AdminDetails, owner_id: int | None) -> int | None:
    owner = catalog_owner(admin, owner_id)
    if owner is not None and await directory_username(db, owner, include_owner=admin.is_owner) is None:
        raise HTTPException(403, "Administrator is outside the read scope")
    return owner if is_scope_all(admin, "subscriptions", "read") else admin.id


async def _authorized(request, token, owner_id, scope):
    try:
        async with SessionLocal() as db:
            admin = await require_permission_for_request(request, db, token, "subscriptions", "read")
            return await _scope(db, admin, owner_id) == scope
    except HTTPException:
        return False


async def _next_signal(signal: asyncio.Event) -> str:
    try:
        await asyncio.wait_for(signal.wait(), _KEEPALIVE)
    except TimeoutError:
        return "keepalive"
    await asyncio.sleep(_COALESCE)
    signal.clear()
    return "subscriptions.traffic"


async def _events(request, token, owner_id, scope):
    clock = asyncio.get_running_loop().time
    check = clock() + _REAUTHORIZE
    with subscribe(scope) as signal:
        # A new listener must catch up with commits missed before connection or during a network outage.
        yield "event: subscriptions.ready\ndata: {}\n\n"
        while True:
            event = await _next_signal(signal)
            if clock() >= check:
                if not await _authorized(request, token, owner_id, scope):
                    return
                check = clock() + _REAUTHORIZE
            yield f"event: {event}\ndata: {{}}\n\n"


@router.get("/traffic/events", response_class=StreamingResponse, responses={200: {"content": {"text/event-stream": {}}}})
async def subscription_traffic_events(
    request: Request,
    owner_id: Annotated[int | None, Query(ge=1, le=2_147_483_647)] = None,
    token: str | None = Depends(oauth2_scheme),
    db=Depends(get_db),
    admin: AdminDetails = Depends(require_permission("subscriptions", "read")),
):
    scope = await _scope(db, admin, owner_id)
    await db.close()
    return StreamingResponse(_events(request, token, owner_id, scope), media_type="text/event-stream", headers={
        "Cache-Control": "private, no-store, no-transform", "X-Accel-Buffering": "no",
    })
