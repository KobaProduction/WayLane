"""The selected Xray assignment is an authenticated, guarded queue operation."""

import asyncio
import hashlib
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from fastapi import FastAPI, HTTPException
from google.protobuf.json_format import MessageToDict
from httpx import ASGITransport, AsyncClient
from sqlalchemy import insert, select
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.db.base import Base, get_db
from app.db.models import CoreConfig, CoreType, node_agent_operations, node_agent_registrations, node_agent_xray_desired
from app.models.admin import AdminDetails, AdminRoleData
from app.node_binary_transport import adapters as control
from app.routers.authentication import get_current
from app.routers.core import router as core_router
from app.routers.node_registry import node_registry_router
from tests.database import isolated_engine

PERMISSIONS = {"nodes": {"read": True, "update_core": True}, "cores": {"read": True}}
CAPABILITIES = ["xray.protobuf.binary"]
CONFIG = {"inbounds": [], "outbounds": [{"tag": "direct", "protocol": "freedom"}]}


def _app(sessions, denied):
    app = FastAPI()
    app.include_router(core_router)
    app.include_router(node_registry_router)

    async def identity():
        if denied == "anonymous":
            raise HTTPException(401, "A test admin token is required")
        permissions = {resource: actions.copy() for resource, actions in PERMISSIONS.items()}
        if denied:
            resource, action = denied.split(".")
            del permissions[resource][action]
        return AdminDetails(username="local-fixture", role=AdminRoleData(permissions=permissions))

    async def database():
        async with sessions() as db:
            yield db

    app.dependency_overrides[get_current] = identity
    app.dependency_overrides[get_db] = database
    return app


async def _seed(sessions, blocking):
    now = datetime.now(UTC)
    node, sibling = str(uuid4()), str(uuid4())
    secret = f"wl_node_{node}_synthetic"
    async with sessions.begin() as db:
        core = CoreConfig(name="Saved profile", type=CoreType.xray, config=CONFIG)
        other = CoreConfig(name="Other profile", type=CoreType.xray, config=CONFIG)
        db.add_all([core, other])
        await db.flush()
        for identity in (node, sibling):
            registration = {
                "node_uuid": identity, "secret_hash": hashlib.sha256(secret.encode()).hexdigest(),
                "display_name": f"Fixture {identity}", "status": "approved", "agent_version": "fixture",
                "capabilities": CAPABILITIES, "created_at": now, "last_seen_at": now,
            }
            desired = {
                "node_uuid": identity, "generation": 4, "action": "deploy", "image_version": "latest",
                "config": {**CONFIG, "fixture-prior-generation": 4}, "region": "fixture",
                "source_core_id": core.id, "applied_generation": 4, "runtime_status": "running",
                "updated_at": now, "reported_at": now,
            }
            if identity == node:
                if blocking == "offline":
                    registration["last_seen_at"] = now - timedelta(seconds=95)
                elif blocking == "never-seen":
                    registration["last_seen_at"] = None
                elif blocking == "unapproved":
                    registration["status"] = "pending_approval"
                elif blocking == "incapable":
                    registration["capabilities"] = []
                elif blocking == "unsettled":
                    desired["applied_generation"] = 3
                elif blocking == "stopping":
                    desired["action"] = "stop"
                elif blocking == "unassigned":
                    desired["source_core_id"] = other.id
                elif blocking in {"pending", "stopped", "error", "requires_restart"}:
                    desired["runtime_status"] = blocking
            await db.execute(insert(node_agent_registrations).values(**registration))
            await db.execute(insert(node_agent_xray_desired).values(**desired))
        if blocking in {"lifecycle-pending", "lifecycle-running"}:
            await db.execute(insert(node_agent_operations).values(
                node_uuid=node, operation_id=str(uuid4()), generation=1, action="reconnect",
                status=blocking.split("-")[1], phase="queued", progress=0, created_at=now, updated_at=now,
            ))
    return core.id, node, sibling, secret


async def _rows(sessions):
    async with sessions() as db:
        rows = (await db.execute(select(node_agent_xray_desired))).mappings()
        return {row["node_uuid"]: dict(row) for row in rows}


async def _started_session(node, secret):
    session = control.AgentBinarySession(node, secret)
    await session.receive(control.new_message("hello", node))
    assert (await session.outgoing.get()).kind == "hello_ack"
    await session.receive(control.new_message("telemetry", node, payload={
        "node_version": "fixture", "capabilities": CAPABILITIES,
    }))
    return session


async def _check_delivery(sessions, monkeypatch, node, sibling, secret):
    monkeypatch.setattr(control, "SessionLocal", sessions)
    session = await _started_session(node, secret)
    await session.push_desired()
    message = session.outgoing.get_nowait()
    assert (message.kind, message.generation, message.operation) == ("desired", 5, "deploy")
    assert MessageToDict(message.payload)["config"] == CONFIG
    assert session.outgoing.empty()
    await session.receive(control.new_message(
        "result", node, core_id=control.CORE_ID, generation=4, status="running",
    ))
    assert session.outgoing.get_nowait().status == "stale"
    assert (await _rows(sessions))[node]["runtime_status"] == "pending"
    await session.receive(control.new_message(
        "result", node, core_id=control.CORE_ID, generation=5, status="running",
    ))
    assert session.outgoing.get_nowait().status == "accepted"
    rows = await _rows(sessions)
    assert rows[node]["runtime_status"] == "running" and rows[node]["applied_generation"] == 5
    assert rows[sibling]["generation"] == rows[sibling]["applied_generation"] == 4


@pytest.mark.parametrize("blocking", [
    None, "offline", "never-seen", "unapproved", "incapable", "unsettled", "stopping",
    "unassigned", "pending", "stopped", "error", "requires_restart", "lifecycle-pending",
    "lifecycle-running", "stale-generation", "stale-revision",
    "anonymous", "nodes.read", "nodes.update_core", "cores.read",
])
def test_targeted_apply_fences_one_real_queued_wss_deploy(tmp_path, monkeypatch, blocking):
    async def exercise():
        engine = isolated_engine()
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with engine.begin() as conn:
                await conn.run_sync(Base.metadata.create_all)
            core_id, node, sibling, secret = await _seed(sessions, blocking)
            before = await _rows(sessions)
            denied = blocking if blocking in {"anonymous", "nodes.read", "nodes.update_core", "cores.read"} else None
            async with AsyncClient(transport=ASGITransport(app=_app(sessions, denied)), base_url="http://test") as client:
                list_path = f"/api/node-registry/cores/{core_id}/assignments"
                listed = await client.get(list_path)
                if denied not in {"anonymous", "nodes.read", "cores.read"}:
                    assert listed.status_code == 200
                    rows = {row["node_uuid"]: row for row in listed.json()["assignments"]}
                    assert rows[sibling] == {
                        "node_uuid": sibling, "display_name": f"Fixture {sibling}", "registration_status": "approved",
                        "runtime_status": "running", "generation": 4, "applied_generation": 4, "apply_available": True,
                    }
                    if blocking != "unassigned":
                        available = blocking in {None, "stale-generation", "stale-revision", "nodes.update_core"}
                        assert rows[node]["apply_available"] is available
                        assert not {"last_seen_at", "capabilities", "config", "lifecycle_active"} & rows[node].keys()
                    else:
                        assert node not in rows
                path = f"/api/core/{core_id}/assignments/{node}/apply"
                resp = await client.post(path, params={
                    "expected_generation": 3 if blocking == "stale-generation" else 4,
                    "expected_revision": 2 if blocking == "stale-revision" else 1,
                })
                if blocking:
                    assert resp.status_code == (401 if denied == "anonymous" else 403 if denied else 409)
                    assert await _rows(sessions) == before
                    return
                assert resp.status_code == 200 and resp.json() == {"queued_nodes": 1, "status": "queued"}
                after = await _rows(sessions)
                assert after[sibling] == before[sibling]
                assert after[node]["generation"] == 5 and after[node]["applied_generation"] == 4
                assert after[node]["runtime_status"] == "pending" and after[node]["action"] == "deploy"
                assert after[node]["config"] == CONFIG
                assert after[node]["source_core_id"] == core_id and after[node]["region"] == "fixture"
                repeat = await client.post(path, params={"expected_generation": 5, "expected_revision": 1})
                assert repeat.status_code == 409 and await _rows(sessions) == after
            await _check_delivery(sessions, monkeypatch, node, sibling, secret)
        finally:
            await engine.dispose()

    asyncio.run(exercise())
