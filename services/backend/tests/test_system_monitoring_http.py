from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
import pytest_asyncio
from apscheduler.schedulers.base import STATE_PAUSED, STATE_RUNNING, STATE_STOPPED
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import insert
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app import _scheduler_instance
from app.db.base import Base, get_db
from app.db.models import Admin, Subscription, SubscriptionStatus, System, node_agent_registrations
from app.models.admin import AdminDetails, AdminRoleData
from app.nats import scheduler_rpc
from app.routers.authentication import get_current
from app.routers.system import router
from app.system_monitoring import adapters
from role import Role

_FIXTURE_NOW = datetime(2026, 12, 17, 12, tzinfo=UTC)


@pytest_asyncio.fixture
async def system_http(tmp_path):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'system.db'}")
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    app = FastAPI()
    app.include_router(router)

    async def session():
        async with sessions() as db:
            yield db

    app.dependency_overrides[get_db] = session
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://fixture") as http:
            yield app, http, sessions
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_registered_subscription_route_preserves_named_own_global_and_permission_reason(system_http):
    app, http, sessions = system_http
    async with sessions() as db:
        viewer = Admin(username="fixture-viewer", hashed_password="fixture", used_traffic=17)
        peer = Admin(username="fixture-peer", hashed_password="fixture", used_traffic=31)
        db.add_all([viewer, peer, System(uplink=81, downlink=92)])
        await db.flush()
        db.add_all([
            Subscription(admin_id=viewer.id, online_at=datetime.now(UTC)),
            Subscription(admin_id=peer.id, status=SubscriptionStatus.limited),
        ])
        await db.commit()
    url = "/api/system/subscriptions"

    def as_viewer(permissions):
        actor = AdminDetails(
            id=viewer.id, username=viewer.username, used_traffic=17,
            role=AdminRoleData(permissions=permissions),
        )
        app.dependency_overrides[get_current] = lambda: actor

    as_viewer({"subscriptions": {"read": True}})
    global_response = await http.get(url)
    assert global_response.status_code == 200
    assert global_response.json() == {
        "total_subscriptions": 2, "online_subscriptions": 1, "active_subscriptions": 1,
        "on_hold_subscriptions": 0, "disabled_subscriptions": 0, "expired_subscriptions": 0,
        "limited_subscriptions": 1, "incoming_bandwidth": 81, "outgoing_bandwidth": 92,
    }
    hidden = await http.get(url, params={"admin_username": "missing"})
    assert hidden.status_code == 200 and hidden.json()["outgoing_bandwidth"] == 17
    assert hidden.json()["total_subscriptions"] == 1
    assert (await http.get("/api/system")).status_code == 403

    as_viewer({"subscriptions": {"read": {"scope": 1}}, "admins": {"read": True}})
    peer_response = await http.get(url, params={"admin_username": peer.username})
    assert peer_response.status_code == 200
    assert peer_response.json()["outgoing_bandwidth"] == 31
    assert peer_response.json()["limited_subscriptions"] == 1
    missing = await http.get(url, params={"admin_username": "missing"})
    assert missing.status_code == 404 and missing.json() == {"detail": "Admin not found"}
    as_viewer({"system": {"read": True}})
    assert (await http.get(url)).status_code == 403


async def _registration(sessions, status, last_seen_at):
    async with sessions() as db:
        await db.execute(insert(node_agent_registrations).values(
            node_uuid=str(uuid4()), secret_hash="0" * 64, display_name="fixture",
            status=status, agent_version="fixture", capabilities=[], created_at=_FIXTURE_NOW,
            last_seen_at=last_seen_at,
        ))
        await db.commit()


@pytest.mark.asyncio
async def test_registered_workers_route_keeps_sql_heartbeat_distinct_from_scheduler(system_http, monkeypatch):
    app, http, sessions = system_http
    app.dependency_overrides[get_current] = lambda: AdminDetails(username="fixture", role=AdminRoleData())
    url = "/api/workers/health"
    assert (await http.get(url)).status_code == 403

    actor = AdminDetails(username="fixture", role=AdminRoleData(permissions={"system": {"read": True}}))
    app.dependency_overrides[get_current] = lambda: actor
    monkeypatch.setattr(adapters.SqlNatsWorkerHealthReader, "now", lambda _reader: _FIXTURE_NOW)
    monkeypatch.setattr(adapters, "runtime_settings", SimpleNamespace(role=Role.BACKEND))
    monkeypatch.setattr(adapters, "is_nats_enabled", lambda: False)
    request = AsyncMock(side_effect=TimeoutError("fixture timeout"))
    monkeypatch.setattr(adapters.scheduler_nats_client, "request", request)
    await _registration(sessions, "pending", _FIXTURE_NOW)

    no_approved = await http.get(url)
    assert no_approved.status_code == 200 and no_approved.json() == {
        "scheduler": {"status": "disabled", "response_time_ms": None, "error": None},
        "node": {"status": "disabled", "response_time_ms": None, "error": "No approved WayLane Nodes"},
    }
    request.assert_not_awaited()

    await _registration(sessions, "approved", _FIXTURE_NOW - timedelta(seconds=90))
    monkeypatch.setattr(adapters, "is_nats_enabled", lambda: True)
    healthy = (await http.get(url)).json()
    request.assert_awaited_once_with("health_check", {}, 5.0)
    assert healthy["node"] == {"status": "ok", "response_time_ms": None, "error": None}
    assert healthy["scheduler"]["status"] == "down" and healthy["scheduler"]["error"] == "fixture timeout"
    assert healthy["scheduler"]["response_time_ms"] >= 0

    await _registration(sessions, "approved", None)
    assert (await http.get(url)).json()["node"] == {
        "status": "down", "response_time_ms": None,
        "error": "One or more approved Nodes have stale WSS telemetry",
    }


@pytest.mark.asyncio
@pytest.mark.parametrize(("state", "status", "reason"), [
    (STATE_RUNNING, "ok", None),
    (STATE_PAUSED, "down", "Scheduler is paused"),
    (STATE_STOPPED, "down", "Scheduler is stopped"),
])
async def test_scheduler_health_reports_real_state_locally_and_over_rpc(system_http, monkeypatch, state, status, reason):
    app, http, _ = system_http
    actor = AdminDetails(username="fixture", role=AdminRoleData(permissions={"system": {"read": True}}))
    app.dependency_overrides[get_current] = lambda: actor
    monkeypatch.setattr(adapters, "runtime_settings", SimpleNamespace(role=Role.ALL_IN_ONE))
    monkeypatch.setattr(adapters, "is_nats_enabled", lambda: False)
    monkeypatch.setattr(_scheduler_instance.scheduler, "state", state)
    request = AsyncMock()
    monkeypatch.setattr(adapters.scheduler_nats_client, "request", request)
    local = (await http.get("/api/workers/health")).json()["scheduler"]
    assert local == {"status": status, "response_time_ms": None, "error": reason}
    request.assert_not_awaited()

    monkeypatch.setattr(adapters, "is_nats_enabled", lambda: True)
    request.return_value = await scheduler_rpc._scheduler_rpc_service._dispatch_rpc("health_check", {})
    remote = (await http.get("/api/workers/health")).json()["scheduler"]
    assert remote["status"] == status and remote["error"] == reason
    assert remote["response_time_ms"] >= 0


@pytest.mark.asyncio
async def test_standby_does_not_answer_scheduler_health(monkeypatch):
    monkeypatch.setattr(scheduler_rpc.leader, "needs_job_leader", lambda: True)
    monkeypatch.setattr(scheduler_rpc.leader, "is_job_leader", lambda: False)
    dispatch = AsyncMock()
    monkeypatch.setattr(scheduler_rpc.BaseRpcService, "_handle_rpc", dispatch)
    await scheduler_rpc._scheduler_rpc_service._handle_rpc(None)
    dispatch.assert_not_awaited()
    monkeypatch.setattr(scheduler_rpc.leader, "is_job_leader", lambda: True)
    await scheduler_rpc._scheduler_rpc_service._handle_rpc(None)
    dispatch.assert_awaited_once()
