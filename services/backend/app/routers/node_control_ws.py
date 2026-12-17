"""Agent-initiated WebSocket binary Protobuf control transport."""

import asyncio
from uuid import UUID

from fastapi import APIRouter, HTTPException, WebSocket, WebSocketDisconnect
from starlette.websockets import WebSocketState

from app.db.base import SessionLocal
from app.node_binary_transport.adapters import MAX_BINARY_FRAME, AgentBinarySession, check_agent, decode_frame
from app.node_event_history.adapters import append_node_event
from app.observability.adapters.logging import get_logger
from app.observability.operations import emit
from app.xray_resources.adapters import sql_agent_exchange
from app.xray_traffic.adapters import record_usage_payload

router = APIRouter(prefix="/api/node-control", tags=["Node agent binary control"])
logger = get_logger("node-control-wss")


async def record_connection_event(node_uuid: str, kind: str) -> None:
    """Best-effort sanitized diagnostics; WSS availability is independent of logging."""
    emit("node.wss", node_uuid=node_uuid, outcome=kind)
    try:
        async with SessionLocal() as db:
            await append_node_event(db, node_uuid, kind=kind, status=kind)
            await db.commit()
    except Exception:
        logger.warning("Node WSS event history unavailable (%s)", kind)


async def _authenticate_socket(ws: WebSocket) -> tuple[str, str] | None:
    node_uuid = ws.query_params.get("node_uuid", "")
    secret = ws.headers.get("x-node-secret", "")
    if ws.headers.get("origin"):
        return None  # Browser-origin credential reuse is not supported.
    offered = [part.strip() for part in ws.headers.get("sec-websocket-protocol", "").split(",")]
    if "waylane.pb.v1" not in offered:
        return None
    try:
        UUID(node_uuid)
        await check_agent(node_uuid, secret)
    except (HTTPException, ValueError):
        return None
    return node_uuid, secret


async def _read_frames(ws: WebSocket, session: AgentBinarySession) -> None:
    try:
        while not session.stopped.is_set():
            event = await ws.receive()
            if event.get("type") == "websocket.disconnect":
                return
            frame = event.get("bytes")
            if frame is None:
                raise ValueError("WebSocket text frames are prohibited")
            await session.receive(decode_frame(frame))
    except WebSocketDisconnect:
        pass
    except (ValueError, HTTPException):
        emit("node.wss", node_uuid=session.node_uuid, outcome="protocol_error")
        await ws.close(code=1008, reason="Binary control protocol rejected")
    finally:
        await session.close()


async def _send_frames(ws: WebSocket, session: AgentBinarySession) -> None:
    async for message in session.outputs():
        frame = message.SerializeToString()
        if len(frame) > MAX_BINARY_FRAME:
            await ws.close(code=1009)
            break
        await ws.send_bytes(frame)


async def _close_connected_socket(ws: WebSocket) -> None:
    if (ws.client_state is not WebSocketState.DISCONNECTED
            and ws.application_state is not WebSocketState.DISCONNECTED):
        try:
            await ws.close(code=1000)
        except (OSError, RuntimeError, WebSocketDisconnect):
            # Disconnect can race the transport state check.
            pass


async def _run_session(ws: WebSocket, session: AgentBinarySession) -> None:
    tasks = [
        asyncio.create_task(_read_frames(ws, session)),
        asyncio.create_task(_send_frames(ws, session)),
        asyncio.create_task(session.publisher()),
    ]
    try:
        # Revocation can stop the publisher even when the Agent sends no new frames.
        await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
    finally:
        await session.close()
        await record_connection_event(session.node_uuid, "disconnected")
        for task in tasks:
            if not task.done():
                task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        await _close_connected_socket(ws)


@router.websocket("/control/ws")
async def control_websocket(ws: WebSocket):
    identity = await _authenticate_socket(ws)
    if identity is None:
        emit("node.wss", outcome="rejected")
        await ws.close(code=1008)
        return
    node_uuid, secret = identity
    await ws.accept(subprotocol="waylane.pb.v1")
    await record_connection_event(node_uuid, "connected")
    session = AgentBinarySession(node_uuid, secret, xray_exchange=sql_agent_exchange, record_usage=record_usage_payload)
    await _run_session(ws, session)
