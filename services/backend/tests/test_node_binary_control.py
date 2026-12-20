"""Binary WebSocket Node control regressions (no secrets logged)."""
import asyncio
from datetime import UTC, datetime, timedelta
from sqlite3 import SQLITE_BUSY, SQLITE_ERROR, SQLITE_LOCKED, OperationalError as SQLiteOperationalError
from types import SimpleNamespace

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import insert
from sqlalchemy.exc import DBAPIError, OperationalError, TimeoutError as SQLAlchemyTimeoutError
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from starlette.websockets import WebSocketDisconnect

from app.db.base import Base
from app.db.models import (
    node_agent_events,
    node_agent_registrations,
    node_agent_xray_desired,
    node_agent_xray_managed_inbounds,
)
from app.db.node_machine_metrics import read_machine_metrics
from app.node_binary_transport import adapters as control
from app.node_subscription_sync.domain import MANUAL_SYNC_ACTION, MANUAL_SYNC_CAPABILITY
from app.routers.node_control_ws import router as ws_router

NODE_UUID="0192b532-184f-41bc-9952-78e15b14cc55"
SECRET="wl_node_" + NODE_UUID + "_0123456789012345678901234567890123456789012"
QA_CONFIG={"inbounds":[{"tag":"qa","protocol":"socks","port":18443,
                         "settings":{"auth":"password","accounts":[{"user":"qa","pass":"synthetic"}]}}],
           "outbounds":[{"tag":"direct","protocol":"freedom"}]}


async def seed(sessions):
    node=NODE_UUID
    async with sessions() as db:
        await db.execute(insert(node_agent_registrations).values(
            node_uuid=node,secret_hash=control.hashlib.sha256(SECRET.encode()).hexdigest(),
            invitation_id=None,display_name="qa-binary",agent_version="0.1.0",status="approved",
            capabilities=[],created_at=datetime.now(UTC),last_seen_at=None))
        await db.execute(insert(node_agent_xray_desired).values(
            node_uuid=node,generation=1,action="deploy",image_version="26.10.21",
            config=QA_CONFIG,region=None,runtime_status="pending",last_error=None,
            updated_at=datetime.now(UTC)))
        await db.commit()
    return node


@pytest.fixture
def runtime(tmp_path, monkeypatch, request):
    pool = {"pool_size": 1, "max_overflow": 0, "pool_timeout": 1} if getattr(request, "param", False) else {}
    engine = create_async_engine("sqlite+aiosqlite:///" + str(tmp_path / "binary-control.db"), **pool)
    async def startup():
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
    asyncio.run(startup())
    factory=async_sessionmaker(engine,expire_on_commit=False)
    monkeypatch.setattr(control,"SessionLocal",factory)
    node=asyncio.run(seed(factory))
    yield node,factory
    asyncio.run(engine.dispose())


def test_protobuf_schema_exposes_binary_envelope_without_grpc_rpc():
    from app.controlpb import control_pb2 as pb
    assert pb.DESCRIPTOR.services_by_name == {}
    assert "Envelope" in pb.DESCRIPTOR.message_types_by_name


def test_websocket_only_binary_protobuf_frames_and_desired_state(runtime):
    """Drive the real FastAPI ASGI WebSocket without TestClient teardown races.

    Starlette's TestClient starts an anyio portal and may cancel its future
    during context-manager exit on Python 3.14.9. A deterministic ASGI harness
    preserves the same authentication, binary frames and state assertions.
    """
    node, factory = runtime
    app = FastAPI()
    app.include_router(ws_router)

    async def run_connection(secret: str | None):
        inbound = asyncio.Queue()
        outbound = asyncio.Queue()
        headers = [(b"sec-websocket-protocol", b"waylane.pb.v1")]
        if secret is not None:
            headers.append((b"x-node-secret", secret.encode()))
        scope = {
            "type": "websocket", "asgi": {"version": "3.0"},
            "path": "/api/node-control/control/ws",
            "raw_path": b"/api/node-control/control/ws",
            "query_string": f"node_uuid={node}".encode(),
            "scheme": "ws", "headers": headers,
            "subprotocols": ["waylane.pb.v1"],
            "server": ("testserver", 80), "client": ("127.0.0.1", 12345),
            "root_path": "", "state": {},
        }

        async def receive():
            return await inbound.get()

        async def send(message):
            await outbound.put(message)

        task = asyncio.create_task(app(scope, receive, send))
        await inbound.put({"type": "websocket.connect"})
        first = await asyncio.wait_for(outbound.get(), timeout=5)
        return first, inbound, outbound, task

    async def scenario():
        denied, _, _, denied_task = await run_connection(None)
        assert denied["type"] == "websocket.close"
        assert denied["code"] == 1008
        await asyncio.wait_for(denied_task, timeout=5)

        accepted, inbound, outbound, task = await run_connection(SECRET)
        assert accepted["type"] == "websocket.accept"
        assert accepted["subprotocol"] == "waylane.pb.v1"

        async def send_frame(frame):
            await inbound.put({"type": "websocket.receive", "bytes": frame.SerializeToString()})

        async def next_frame():
            message = await asyncio.wait_for(outbound.get(), timeout=8)
            assert message["type"] == "websocket.send", message
            assert message.get("text") is None
            return control.decode_frame(message["bytes"])

        await send_frame(control.new_message("hello", node))
        ack = await next_frame()
        assert ack.kind == "hello_ack"
        assert ack.payload.fields["binary_only"].bool_value is True

        desired = await next_frame()
        assert desired.kind == "desired" and desired.generation == 1
        assert desired.operation == "deploy" and desired.core_id == "xray/default"
        assert desired.payload.fields["config"].struct_value.fields["inbounds"].list_value.values

        response = control.new_message("result", node, generation=1,
                                       core_id="xray/default", status="running")
        await send_frame(response)
        confirmation = await next_frame()
        assert confirmation.kind == "ack" and confirmation.status == "accepted"
        await inbound.put({"type": "websocket.disconnect", "code": 1000})
        await asyncio.wait_for(task, timeout=5)

    asyncio.run(scenario())

    async def inspect():
        async with factory() as db:
            row = await db.execute(node_agent_xray_desired.select())
            return row.mappings().first()
    row = asyncio.run(inspect())
    assert row["applied_generation"] == 1 and row["runtime_status"] == "running"


def _sqlite_preparation_error(code: int, diagnostic: str = "synthetic storage diagnostic") -> OperationalError:
    original = SQLiteOperationalError(diagnostic)
    original.sqlite_errorcode = code
    return OperationalError(None, None, original)


def test_xray_preparation_retry_uses_only_typed_known_storage_failures():
    class DriverError(Exception):
        sqlstate = "40001"

    assert control._retryable_xray_preparation_error(SQLAlchemyTimeoutError(), "postgresql")
    assert control._retryable_xray_preparation_error(
        DBAPIError(None, None, RuntimeError(), connection_invalidated=True), "postgresql",
    )
    assert control._retryable_xray_preparation_error(OperationalError(None, None, DriverError()), "postgresql")
    assert not control._retryable_xray_preparation_error(OperationalError(None, None, DriverError()), "sqlite")
    assert control._retryable_xray_preparation_error(_sqlite_preparation_error(SQLITE_BUSY), "sqlite")
    assert control._retryable_xray_preparation_error(_sqlite_preparation_error(SQLITE_LOCKED | 0x100), "sqlite")
    assert not control._retryable_xray_preparation_error(_sqlite_preparation_error(SQLITE_ERROR), "sqlite")
    assert not control._retryable_xray_preparation_error(OperationalError(None, None, RuntimeError("database is locked")), "sqlite")
    assert not control._retryable_xray_preparation_error(ValueError("invalid native config"), "sqlite")


@pytest.mark.parametrize(
    ("runtime", "outcome"),
    [
        pytest.param(True, "retry_succeeds", id="retry-succeeds-one-connection"),
        pytest.param(False, "newer_before_retry", id="newer-before-retry"),
        pytest.param(False, "revoked_before_retry", id="revoked-before-retry"),
        pytest.param(False, "newer_during_retry", id="newer-during-retry"),
        pytest.param(False, "revoked_during_retry", id="revoked-during-retry"),
        pytest.param(False, "exhausted", id="exhausted"),
    ],
    indirect=["runtime"],
)
def test_wss_pre_enqueue_sql_retry_is_bounded_and_reads_fresh_state(runtime, outcome):
    node, sessions = runtime
    attempts = []
    exchanges = []

    async def set_generation(generation):
        async with sessions.begin() as db:
            await db.execute(node_agent_xray_desired.update().where(node_agent_xray_desired.c.node_uuid == node).values(
                generation=generation, runtime_status="pending", last_error=None,
            ))

    async def revoke():
        async with sessions.begin() as db:
            await db.execute(node_agent_registrations.update().where(node_agent_registrations.c.node_uuid == node).values(
                status="revoked",
            ))

    async def state():
        async with sessions() as db:
            return (await db.execute(node_agent_xray_desired.select())).mappings().one()

    class Exchange:
        def __init__(self, db):
            exchanges.append(db)
            self.generation = 0

        async def compose_config(self, node_id, desired):
            assert node_id == node
            self.generation = desired.generation
            attempts.append(self.generation)
            return {"inbounds": [{"tag": "rendered"}]}

        async def certificates(self, node_id):
            assert node_id == node
            if len(attempts) == 1 or outcome == "exhausted":
                raise _sqlite_preparation_error(SQLITE_BUSY)
            if self.generation == 1 and outcome == "newer_during_retry":
                await set_generation(2)
            if self.generation == 1 and outcome == "revoked_during_retry":
                await revoke()
            return []

    async def scenario():
        agent = control.AgentBinarySession(node, SECRET, xray_exchange=Exchange)
        await agent.receive(control.new_message("hello", node))
        assert agent.outgoing.get_nowait().kind == "hello_ack"
        await agent.push_desired()
        assert attempts == [1] and agent.outgoing.empty()
        initial = await state()
        assert (initial["generation"], initial["runtime_status"], initial["last_error"]) == (1, "pending", None)

        if outcome == "newer_before_retry":
            await set_generation(2)
        elif outcome == "revoked_before_retry":
            await revoke()

        if outcome.startswith("revoked"):
            with pytest.raises(HTTPException) as denied:
                await agent.push_desired()
            assert denied.value.status_code == 403
            assert attempts == ([1] if outcome == "revoked_before_retry" else [1, 1])
            assert agent.outgoing.empty()
            assert (await state())["last_error"] is None
            return

        await agent.push_desired()
        assert len(exchanges) == 2 and exchanges[0] is not exchanges[1]
        if outcome == "newer_during_retry":
            assert attempts == [1, 1] and agent.outgoing.empty()
            await agent.push_desired()
            assert attempts == [1, 1, 2]

        if outcome == "exhausted":
            failed = await state()
            assert (failed["generation"], failed["runtime_status"]) == (1, "error")
            assert failed["last_error"] == "Saved Xray Core preset cannot be prepared; reapply after repair"
            assert agent.outgoing.empty()
        else:
            expected_generation = 2 if outcome.startswith("newer") else 1
            desired = agent.outgoing.get_nowait()
            assert (desired.kind, desired.generation, desired.operation) == ("desired", expected_generation, "deploy")
            assert (await state())["runtime_status"] == "pending"
        earlier_attempts = attempts.copy()
        await agent.push_desired()
        assert attempts == earlier_attempts and agent.outgoing.empty()

    asyncio.run(scenario())


@pytest.mark.parametrize("unknown_sql", [False, True], ids=["invalid-material", "unknown-storage-error"])
def test_wss_injected_xray_exchange_preserves_generation_and_sanitizes_failure(runtime, caplog, unknown_sql):
    node, sessions = runtime
    calls = []
    private_error = "synthetic-sensitive-error"
    certificate = {"inbound_tag": "qa", "revision": 4, "certificate": "synthetic-cert", "private_key": "synthetic-key"}

    class Exchange:
        generation = 0

        async def compose_config(self, node_id, desired):
            assert node_id == node
            assert desired.saved_config == QA_CONFIG
            assert desired.source_core is None
            self.generation = desired.generation
            calls.append(("config", self.generation))
            return {"inbounds": [{"tag": "rendered"}]}

        async def certificates(self, node_id):
            assert node_id == node
            calls.append(("tls", self.generation))
            if self.generation == 1:
                if unknown_sql:
                    raise _sqlite_preparation_error(SQLITE_ERROR, private_error)
                raise ValueError(private_error)
            return [certificate]

    async def load_state():
        async with sessions() as db:
            return (await db.execute(node_agent_xray_desired.select())).mappings().one()

    async def scenario():
        agent = control.AgentBinarySession(node, SECRET, xray_exchange=lambda _: Exchange())
        await agent.push_desired()
        assert calls == []
        await agent.receive(control.new_message("hello", node))
        assert agent.outgoing.get_nowait().kind == "hello_ack"

        await agent.push_desired()
        assert agent.outgoing.empty()
        failed = await load_state()
        assert failed["generation"] == 1 and failed["runtime_status"] == "error"
        assert failed["last_error"] == "Saved Xray Core preset cannot be prepared; reapply after repair"
        assert failed["config"] == QA_CONFIG
        await agent.push_desired()
        assert calls == [("config", 1), ("tls", 1)]

        async with sessions.begin() as db:
            await db.execute(node_agent_xray_desired.update().where(node_agent_xray_desired.c.node_uuid == node).values(
                generation=2, runtime_status="pending", last_error=None,
            ))
        await agent.push_desired()
        frame = agent.outgoing.get_nowait()
        assert (frame.kind, frame.generation, frame.operation, frame.core_id) == ("desired", 2, "deploy", "xray/default")
        assert control.MessageToDict(frame.payload) == {
            "configured": True, "generation": 2, "applied_generation": 0, "action": "deploy",
            "image_version": "26.10.21", "region": "", "config": {"inbounds": [{"tag": "rendered"}]},
            "tls_certificates": [certificate],
        }
        await agent.push_desired()
        assert calls == [("config", 1), ("tls", 1), ("config", 2), ("tls", 2)]
        assert agent.outgoing.empty()
        assert (await load_state())["config"] == QA_CONFIG

    asyncio.run(scenario())
    assert private_error not in caplog.text



def test_classic_node_uses_host_machine_name_only_when_not_customized(runtime, monkeypatch):
    node, factory = runtime
    now = datetime(2026, 12, 18, 10, tzinfo=UTC)
    monkeypatch.setattr(control, "datetime", SimpleNamespace(now=lambda _tz: now))

    async def check():
        nonlocal now
        async with factory() as db:
            await db.execute(
                node_agent_registrations.update()
                .where(node_agent_registrations.c.node_uuid == node)
                .values(display_name="node-" + node)
            )
            await db.commit()
        session = control.AgentBinarySession(node, SECRET)
        await session.receive(control.new_message("hello", node))
        machine = {
            "scope": "agent-runtime", "hostname": "eu-test-host-01",
            "os": "linux", "arch": "amd64", "cpu_logical_count": 2,
            "memory_total_bytes": 1024, "memory_available_bytes": 512,
            "disk_total_bytes": 1024, "disk_free_bytes": 512,
            "load_1": 0, "uptime_seconds": 12
        }
        await session.receive(control.new_message("telemetry", node, payload={
            "node_version": "0.1.0", "capabilities": [], "machine_metrics": machine
        }))
        async with factory() as db:
            stored = (await db.execute(
                node_agent_registrations.select()
                .where(node_agent_registrations.c.node_uuid == node)
            )).mappings().one()
            assert stored["display_name"] == "eu-test-host-01"
            assert read_machine_metrics(stored["machine_metrics"]) == (machine, now)
            await db.execute(
                node_agent_registrations.update()
                .where(node_agent_registrations.c.node_uuid == node)
                .values(display_name="Operator's name")
            )
            await db.commit()
        now += timedelta(seconds=16)
        machine["hostname"] = "new-machine-host"
        await session.receive(control.new_message("telemetry", node, payload={
            "node_version": "0.1.0", "capabilities": [], "machine_metrics": machine
        }))
        async with factory() as db:
            stored = (await db.execute(node_agent_registrations.select())).mappings().one()
            assert stored["display_name"] == "Operator's name"
            assert read_machine_metrics(stored["machine_metrics"]) == (machine, now)
            reported_at = now
        now += timedelta(seconds=13)
        await session.receive(control.new_message("telemetry", node, payload={"node_version": "0.1.1"}))
        async with factory() as db:
            stored = (await db.execute(node_agent_registrations.select())).mappings().one()
            assert stored["last_seen_at"].replace(tzinfo=UTC) == now
            assert read_machine_metrics(stored["machine_metrics"]) == (machine, reported_at)
        await session.close()

    asyncio.run(check())


def test_rejected_websocket_agent_cannot_handshake(runtime):
    node,_=runtime
    app=FastAPI()
    app.include_router(ws_router)
    with (
        TestClient(app) as client,
        pytest.raises(WebSocketDisconnect),
        client.websocket_connect(
            f"/api/node-control/control/ws?node_uuid={node}",
            headers={"x-node-secret": "invalid"},
            subprotocols=["waylane.pb.v1"],
        ),
    ):
        pass


def test_reject_obsolete_credential_even_if_its_hash_matches(runtime):
    """A saved wl_agent_ credential is not a compatibility login route."""
    from fastapi import HTTPException
    node, factory = runtime
    obsolete = "wl_agent_" + node + "_0123456789012345678901234567890123456789012"

    async def run():
        async with factory() as db:
            await db.execute(
                node_agent_registrations.update().where(
                    node_agent_registrations.c.node_uuid == node
                ).values(secret_hash=control.hashlib.sha256(obsolete.encode()).hexdigest())
            )
            await db.commit()
        with pytest.raises(HTTPException) as exc:
            await control.check_agent(node, obsolete)
        assert exc.value.status_code == 401

    asyncio.run(run())


@pytest.mark.parametrize(("status", "code", "applied", "expected_error"), [
    ("running", "", 2, None),
    ("requires_restart", "xray_sync_not_live", 1, "xray_sync_not_live"),
    ("error", "raw-untrusted-fixture-message", 1, "xray_sync_failed"),
])
def test_manual_xray_sync_fences_binary_delivery_and_typed_receipt(runtime, status, code, applied, expected_error):
    node, sessions = runtime
    managed = ["alpha", "zulu"]
    config = {"inbounds": [
        {"tag": tag, "protocol": "vless", "settings": {"clients": []}} for tag in managed
    ], "outbounds": [{"tag": "direct", "protocol": "freedom"}]}
    fields = node_agent_xray_desired.c

    async def stage():
        async with sessions.begin() as db:
            await db.execute(node_agent_xray_desired.update().where(fields.node_uuid == node).values(
                generation=2, applied_generation=1, action=MANUAL_SYNC_ACTION, config=config, runtime_status="pending",
            ))
            await db.execute(node_agent_xray_managed_inbounds.insert(), [
                {"node_uuid": node, "inbound_tag": tag, "created_at": datetime.now(UTC)} for tag in reversed(managed)
            ])

    async def row_and_events():
        async with sessions() as db:
            row = (await db.execute(node_agent_xray_desired.select())).mappings().one()
            events = (await db.execute(node_agent_events.select())).mappings().all()
            return row, events

    async def run():
        await stage()
        agent = control.AgentBinarySession(node, SECRET)
        await agent.receive(control.new_message("hello", node))
        assert agent.outgoing.get_nowait().kind == "hello_ack"

        async def capabilities(*names):
            await agent.receive(control.new_message("telemetry", node, payload={
                "node_version": "test-version", "capabilities": list(names),
            }))

        async def receipt(action, receipt_status="running", *, generation=2, error=""):
            await agent.receive(control.new_message("result", node, core_id=control.CORE_ID,
                generation=generation, operation=action, status=receipt_status, error_code=error))
            ack = agent.outgoing.get_nowait()
            assert (ack.kind, ack.core_id, ack.generation) == ("ack", control.CORE_ID, generation)
            return ack.status

        await capabilities("xray.protobuf.binary")
        await agent.push_desired()
        assert agent.outgoing.empty()
        assert await receipt(MANUAL_SYNC_ACTION) == "stale"
        await capabilities("xray.protobuf.binary", MANUAL_SYNC_CAPABILITY)
        assert await receipt(MANUAL_SYNC_ACTION) == "stale"  # Not yet sent on this session.

        await agent.push_desired()
        frame = agent.outgoing.get_nowait()
        payload = control.MessageToDict(frame.payload, preserving_proto_field_name=True)
        assert (frame.kind, frame.core_id, frame.generation, frame.operation) == (
            "desired", control.CORE_ID, 2, MANUAL_SYNC_ACTION,
        )
        assert (payload["action"], payload["applied_generation"], payload["managed_inbound_tags"]) == (
            MANUAL_SYNC_ACTION, 1, managed,
        )
        assert payload["config"] == config
        for wrong in ("", "reconfigure"):
            assert await receipt(wrong) == "stale"
        assert await receipt(MANUAL_SYNC_ACTION, generation=1) == "stale"
        assert await receipt(MANUAL_SYNC_ACTION, "stopped") == "stale"
        before, events = await row_and_events()
        assert (before["runtime_status"], before["applied_generation"], events) == ("pending", 1, [])

        assert await receipt(MANUAL_SYNC_ACTION, status, error=code) == "accepted"
        assert await receipt(MANUAL_SYNC_ACTION, "error", error="xray_sync_failed") == "stale"
        final, events = await row_and_events()
        assert (final["runtime_status"], final["applied_generation"], final["last_error"]) == (
            status, applied, expected_error,
        )
        assert [(event["kind"], event["status"], event["generation"]) for event in events] == [
            ("xray_result", status, 2),
        ]
        await agent.close()

    asyncio.run(run())


def test_manual_xray_sync_requires_fresh_websocket_delivery_before_exact_confirmation(runtime, monkeypatch):
    """Use the authenticated ASGI route and binary frames, with test-controlled publish timing."""
    from contextlib import asynccontextmanager

    from app.routers import node_control_ws

    node, sessions = runtime
    app = FastAPI()
    app.include_router(ws_router)
    opened = asyncio.Queue()
    desired = node_agent_xray_desired
    managed = ["managed-first", "managed-second"]
    config = {"inbounds": [
        {"tag": tag, "protocol": "vless", "settings": {"clients": []}} for tag in managed
    ]}

    async def hold_publisher(agent):
        await opened.put(agent)
        await agent.stopped.wait()

    monkeypatch.setattr(control.AgentBinarySession, "publisher", hold_publisher)
    monkeypatch.setattr(node_control_ws, "SessionLocal", sessions)

    async def stage_candidate():
        async with sessions.begin() as db:
            await db.execute(desired.update().where(desired.c.node_uuid == node).values(
                action=MANUAL_SYNC_ACTION, generation=2, applied_generation=1, config=config, runtime_status="pending",
            ))
            await db.execute(node_agent_xray_managed_inbounds.insert(), [
                {"node_uuid": node, "inbound_tag": tag, "created_at": datetime.now(UTC)} for tag in reversed(managed)
            ])

    async def recorded_state():
        async with sessions() as db:
            row = (await db.execute(desired.select().where(desired.c.node_uuid == node))).mappings().one()
            events = await db.execute(node_agent_events.select().where(node_agent_events.c.kind == "xray_result"))
            return row["runtime_status"], row["applied_generation"], [event.generation for event in events]

    @asynccontextmanager
    async def connect():
        inbound, outbound = asyncio.Queue(), asyncio.Queue()
        path = "/api/node-control/control/ws"
        scope = {
            "type": "websocket", "asgi": {"version": "3.0"}, "path": path, "raw_path": path.encode(),
            "query_string": f"node_uuid={node}".encode(), "scheme": "ws",
            "headers": [(b"sec-websocket-protocol", b"waylane.pb.v1"), (b"x-node-secret", SECRET.encode())],
            "subprotocols": ["waylane.pb.v1"], "server": ("fixture", 80), "client": ("127.0.0.1", 12345),
            "root_path": "", "state": {},
        }

        async def send(frame):
            await inbound.put({"type": "websocket.receive", "bytes": frame.SerializeToString()})

        async def read():
            envelope = await asyncio.wait_for(outbound.get(), timeout=5)
            assert envelope["type"] == "websocket.send" and envelope.get("text") is None
            return control.decode_frame(envelope["bytes"])

        task = asyncio.create_task(app(scope, inbound.get, outbound.put))
        try:
            await inbound.put({"type": "websocket.connect"})
            opening = await asyncio.wait_for(outbound.get(), timeout=5)
            assert opening["type"] == "websocket.accept" and opening["subprotocol"] == "waylane.pb.v1"
            agent = await asyncio.wait_for(opened.get(), timeout=5)
            await send(control.new_message("hello", node))
            assert (await read()).kind == "hello_ack"
            await send(control.new_message("telemetry", node, payload={"node_version": "fixture",
                "capabilities": ["xray.protobuf.binary", MANUAL_SYNC_CAPABILITY]}))
            await send(control.new_message("ping", node))
            assert (await read()).kind == "pong"  # Earlier telemetry handled on this same connection.
            yield agent, send, read
        finally:
            await inbound.put({"type": "websocket.disconnect", "code": 1000})
            await asyncio.wait_for(task, timeout=5)

    async def report(send, read, operation=MANUAL_SYNC_ACTION, *, generation=2, status="running", error=""):
        await send(control.new_message("result", node, core_id=control.CORE_ID,
            generation=generation, operation=operation, status=status, error_code=error))
        ack = await read()
        assert (ack.kind, ack.core_id, ack.generation) == ("ack", control.CORE_ID, generation)
        return ack.status

    def scoped_payload(frame):
        assert (frame.kind, frame.operation, frame.core_id, frame.generation) == (
            "desired", MANUAL_SYNC_ACTION, control.CORE_ID, 2,
        )
        payload = control.MessageToDict(frame.payload, preserving_proto_field_name=True)
        assert payload["managed_inbound_tags"] == managed and payload["applied_generation"] == 1
        return payload

    async def run():
        await stage_candidate()
        async with connect() as (first, _, read):
            await first.push_desired()
            delivered = await read()
            first_payload = scoped_payload(delivered)
        assert await recorded_state() == ("pending", 1, [])

        async with connect() as (second, send, read):
            assert second is not first
            # A perfect-looking prior receipt is insufficient without delivery on this socket.
            assert await report(send, read) == "stale"
            assert await recorded_state() == ("pending", 1, [])
            await second.push_desired()
            redelivered = await read()
            assert redelivered.message_id != delivered.message_id
            assert scoped_payload(redelivered) == first_payload
            assert await report(send, read, "") == "stale"
            assert await report(send, read, "reconfigure") == "stale"
            assert await report(send, read, generation=1) == "stale"
            assert await report(send, read, status="stopped") == "stale"
            assert await report(send, read, error="xray_sync_failed") == "stale"
            assert await recorded_state() == ("pending", 1, [])
            assert await report(send, read) == "accepted"
            assert await report(send, read) == "stale"
        assert await recorded_state() == ("running", 2, [2])

    asyncio.run(run())


@pytest.mark.asyncio
async def test_switch_receipts_wake_publisher_without_waiting_for_heartbeat(monkeypatch):
    from unittest.mock import AsyncMock

    agent = control.AgentBinarySession(NODE_UUID, SECRET)
    agent._started = agent._switch_active = True
    monkeypatch.setattr(control, "check_agent", AsyncMock())
    monkeypatch.setattr(agent, "_receive_result", AsyncMock())
    sent = asyncio.Event()
    monkeypatch.setattr(agent, "push_desired", AsyncMock(side_effect=sent.set))
    publisher = asyncio.create_task(agent.publisher())
    try:
        await asyncio.wait_for(sent.wait(), 1)
        sent.clear()
        await agent.receive(control.new_message("result", NODE_UUID, generation=1))
        await asyncio.wait_for(sent.wait(), 1)
        assert agent.push_desired.await_count == 2
    finally:
        await agent.close()
        await asyncio.wait_for(publisher, 1)
