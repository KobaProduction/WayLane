"""Per-node bounded log tails. The browser never supplies a Docker target."""

from time import time
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import StreamingResponse

from app.core_runtime.adapters import node_commands as commands
from app.db.base import SessionLocal, get_db
from app.nats.node_presence import subscribe

from .authentication import oauth2_scheme, require_permission
from .node_presence_http import _authorized, _frame

router = APIRouter()


async def _tail(node, engine, generation):
    async with SessionLocal() as db:
        return await commands.enqueue(db, node, engine, "logs", generation, follow=True)


async def _read_tail(node, operation):
    async with SessionLocal() as db:
        return await commands.lookup(db, node, "logs", operation)


async def _updates(listener, node, row):
    last = None
    until = min(row["expires_at"], time() + 55)
    while row and time() < until:
        if row["status"] == "ok" and row["events"] != last:
            last = row["events"]
            yield _frame("core.logs", last)
        if row["status"] in {"error", "expired"}:
            yield _frame("core.error", {"code": "unavailable"})
            return
        changed = await listener.changes(min(12, until - time()))
        if not changed:
            yield _frame("keepalive", {})
        if changed or row["status"] != "ok":
            row = await _read_tail(node, row["operation_id"])


async def _stream(request, token, node, engine, generation):
    with subscribe(node, "logs") as listener:
        yield _frame("keepalive", {})
        while True:
            try:
                row = await _tail(node, engine, generation)
            except commands.Conflict as exc:
                yield _frame("core.error", {"code": str(exc)})
                return
            async for event in _updates(listener, node, row):
                yield event
                if event.startswith("event: core.error"):
                    return
            if not await _authorized(request, token, "logs"):
                return


@router.get("/logs/stream", response_class=StreamingResponse, dependencies=[
    Depends(require_permission("nodes", "read")), Depends(require_permission("nodes", "logs")),
], responses={200: {"content": {"text/event-stream": {}}}})
async def stream_core_logs(request: Request, node_uuid: UUID, engine: Literal["xray", "blazecore"],
                           generation: int = Query(ge=1, lt=2147483647),
                           token: str | None = Depends(oauth2_scheme), db=Depends(get_db)):
    await db.close()
    return StreamingResponse(
        _stream(request, token, str(node_uuid), engine, generation),
        media_type="text/event-stream",
        headers={"Cache-Control": "private, no-store, no-transform", "X-Accel-Buffering": "no"},
    )
