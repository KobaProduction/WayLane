"""Only scoped subscription observations leave this SSE endpoint."""

from time import time
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import StreamingResponse
from sqlalchemy import select

from app.core_runtime.adapters.connections import CAPABILITY, cache_key, latest
from app.core_runtime.adapters.node_commands import TABLES
from app.core_runtime.domain.connection_history import visible
from app.db.base import SessionLocal, get_db
from app.db.models import Admin, Subscription, node_agent_registrations
from app.nats.node_presence import subscribe
from app.operation.permissions import PermissionDenied, enforce_permission, is_scope_all

from .authentication import oauth2_scheme, require_permission, require_permission_for_request
from .node_presence_http import _frame

router = APIRouter()
RIGHTS = (("nodes", "read"), ("nodes", "stats"), ("nodes", "logs"), ("cores", "read"), ("subscriptions", "read"))


async def _scope(db, admin, snapshot):
    rows = (snapshot["online"] or []) + snapshot["history"]
    ids = {UUID(row["subscription"]) for row in rows}
    if not ids:
        return {}
    query = select(Subscription.uuid, Subscription.admin_id, Admin.username).outerjoin(Admin, Admin.id == Subscription.admin_id)
    if not is_scope_all(admin, "subscriptions", "read"):
        query = query.where(Subscription.admin_id == admin.id)
    owners = {}
    for uid, owner, name in await db.execute(query.where(Subscription.uuid.in_(ids))):
        owners[str(uid)] = name if admin.is_owner or owner == admin.id else None
    return owners


async def _source(db, node, engine, generation):
    current = TABLES[engine].c
    registered = node_agent_registrations.c
    query = select(registered.capabilities).join_from(node_agent_registrations, TABLES[engine], registered.node_uuid == current.node_uuid)
    query = query.where(registered.node_uuid == node, registered.status == "approved",
                        current.generation == generation, current.applied_generation == generation,
                        current.runtime_status == "running", current.reported_at.is_not(None))
    capabilities = await db.scalar(query)
    if capabilities is None:
        return "inactive"
    return "ready" if CAPABILITY in capabilities else "unsupported"


async def _snapshot(request, token, node, engine, generation):
    data = await latest(cache_key(node, engine, generation))
    async with SessionLocal() as db:
        admin = await require_permission_for_request(request, db, token, *RIGHTS[0])
        for resource, action in RIGHTS[1:]:
            enforce_permission(admin, resource, action)
        status = await _source(db, node, engine, generation)
        if status != "ready":
            return {"status": status}
        if not data:
            return {"status": "waiting"}
        owners = await _scope(db, admin, data)
    return {"status": "ready", "owners": owners, **visible(data, owners, time())}


async def _events(request, token, node, engine, generation):
    with subscribe(node, "connections") as listener:
        while True:
            try:
                payload = await _snapshot(request, token, node, engine, generation)
            except (HTTPException, PermissionDenied):
                yield _frame("connections", {"status": "denied"})
                return
            yield _frame("connections", payload)
            if payload["status"] in {"inactive", "unsupported"}:
                return
            await listener.changes(10)


@router.get("/connections/stream", response_class=StreamingResponse,
            dependencies=[Depends(require_permission(*right)) for right in RIGHTS],
            responses={200: {"content": {"text/event-stream": {}}}})
async def stream_connections(request: Request, node_uuid: UUID, engine: Literal["xray", "blazecore"],
                             generation: int = Query(ge=1, lt=2147483647),
                             token: str | None = Depends(oauth2_scheme), db=Depends(get_db)):
    await db.close()
    return StreamingResponse(
        _events(request, token, str(node_uuid), engine, generation), media_type="text/event-stream",
        headers={"Cache-Control": "private, no-store, no-transform", "X-Accel-Buffering": "no"},
    )
