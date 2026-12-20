"""SSE snapshots on connect, scoped deltas on commit and server-side expiry."""

import asyncio
import json
from datetime import UTC, datetime
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.encoders import jsonable_encoder
from fastapi.responses import StreamingResponse

from app.db.base import SessionLocal, get_db
from app.nats.node_presence import subscribe
from app.node_enrollment.adapters import SQLRegistry
from app.node_enrollment.application import Registry
from app.node_observability.adapters import SQLObservations
from app.node_observability.domain import HEARTBEAT_TTL, summary_rows
from app.operation.permissions import PermissionDenied, enforce_permission
from app.release_inventory.adapters.runtime import inventories

from .authentication import oauth2_scheme, require_permission, require_permission_for_request

router = APIRouter()
_KEEPALIVE = 15
_REAUTHORIZE = 60


def _frame(event, data):
    payload = json.dumps(jsonable_encoder(data), separators=(",", ":"), allow_nan=False)
    return f"event: {event}\ndata: {payload}\n\n"


async def _read(db, identities, now):
    nodes = [Registry.public_node(row) for row in await SQLRegistry(db).list_nodes(identities)]
    counters = await SQLObservations(db).counters(32_769, identities)
    stats = summary_rows(nodes, counters if len(counters) <= 32_768 else [], now)
    if len(counters) > 32_768:
        for row in stats:
            row["total_uplink"] = row["total_downlink"] = None
    return {"nodes": nodes, "observations": stats}


class Presence:
    def __init__(self, node):
        self.scope = {node} if node else None
        self.expires = {}
        self.revisions = inventories.revisions.copy()

    def changed_catalogs(self):
        if not self.scope:
            return []
        changed = [name for name, revision in inventories.revisions.items() if self.revisions.get(name) != revision]
        self.revisions = inventories.revisions.copy()
        return changed

    def record(self, snapshot, changes):
        if changes is None:
            self.expires.clear()
        else:
            for node in changes:
                self.expires.pop(node, None)
        for row in snapshot["observations"]:
            node = row["node_uuid"]
            if row["wss_fresh"]:
                self.expires[node] = row["last_seen_at"] + HEARTBEAT_TTL
        return _frame("nodes.snapshot" if changes is None else "nodes.changed", snapshot)

    async def wait(self, listener):
        timeout = _KEEPALIVE
        if self.expires:
            timeout = min(timeout, (min(self.expires.values()) - datetime.now(UTC)).total_seconds())
        changes = await listener.changes(timeout)
        if changes is not None:
            now = datetime.now(UTC)
            changes.update(node for node, deadline in self.expires.items() if deadline <= now)
        return changes


async def _authorized(request, token, permission="stats"):
    try:
        async with SessionLocal() as db:
            admin = await require_permission_for_request(request, db, token, "nodes", "read")
            if permission in ("assignments", "stats_with_assignments"):
                enforce_permission(admin, "cores", "read")
            if permission != "assignments":
                enforce_permission(admin, "nodes", "stats" if permission == "stats_with_assignments" else permission)
        return True
    except (HTTPException, PermissionDenied):
        return False


def _may_read_assignments(admin):
    try:
        enforce_permission(admin, "cores", "read")
        return True
    except PermissionDenied:
        return False


async def _observation(state, changes):
    if changes == set():
        return _frame("keepalive", {})
    async with SessionLocal() as db:
        snapshot = await _read(db, state.scope if changes is None else changes, datetime.now(UTC))
    return state.record(snapshot, changes)


async def _events(request, token, node, assignments=False):
    state = Presence(node)
    clock = asyncio.get_running_loop().time
    check = clock() + _REAUTHORIZE
    with subscribe(node) as listener:
        listener.include_assignments = assignments
        changes = None
        while True:
            if clock() >= check:
                if not await _authorized(request, token, "stats_with_assignments" if assignments else "stats"):
                    return
                check = clock() + _REAUTHORIZE
            if engines := state.changed_catalogs():
                yield _frame("releases.changed", {"engines": engines})
            if assignments and (changes is None or listener.assignments_changed):
                listener.assignments_changed = False
                yield _frame("assignments.changed", {})
            yield await _observation(state, changes)
            changes = await state.wait(listener)


@router.get("/presence", response_class=StreamingResponse, dependencies=[
    Depends(require_permission("nodes", "read")),
], responses={200: {"content": {"text/event-stream": {}}}})
async def node_presence(request: Request, node_uuid: UUID | None = None,
                        token: str | None = Depends(oauth2_scheme), db=Depends(get_db),
                        admin=Depends(require_permission("nodes", "stats"))):
    """Each reconnect starts with current data, including updates missed during disconnection."""
    await db.close()  # Release the authentication transaction before the long-lived response.
    events = _events(request, token, str(node_uuid) if node_uuid else None, _may_read_assignments(admin))
    return StreamingResponse(events, media_type="text/event-stream", headers={
        "Cache-Control": "private, no-store, no-transform", "X-Accel-Buffering": "no",
    })
