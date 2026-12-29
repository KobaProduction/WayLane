"""Presence delivery across post-commit signals, silence and reconnects."""

import asyncio
import json
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.db.base import Base
from app.nats import node_presence as bus
from app.nats.message import MessageTopic
from app.node_enrollment.adapters import SQLRegistry
from app.routers import node_presence_http as sse
from tests.database import isolated_engine
from tests.node_registry_fixture import node_http


def decode(frame, event):
    assert frame.startswith("event: " + event + "\ndata: ") and frame.endswith("\n\n")
    return json.loads(frame.split("data: ", 1)[1])


@pytest.mark.asyncio
async def test_events_follow_commits_expire_and_reconnect(tmp_path, monkeypatch):
    engine = isolated_engine()
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        await exercise_stream(async_sessionmaker(engine), monkeypatch)
    finally:
        await engine.dispose()


@pytest.mark.postgres
@pytest.mark.asyncio
async def test_presence_postgres(postgres_engine, postgres_sessions, monkeypatch):
    async with postgres_engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    await exercise_stream(postgres_sessions, monkeypatch)


async def exercise_stream(sessions, monkeypatch):
    monkeypatch.setattr(sse, "SessionLocal", sessions)
    node = str(uuid4())
    async with sessions() as db:
        registry = SQLRegistry(db)
        await registry.insert_classic(node, "never_expose", "fixture", datetime.now(UTC))
        await registry.commit()
        combined = sse._events(None, None, node, assignments=True)
        assert decode(await anext(combined), "assignments.changed") == {}
        decode(await anext(combined), "nodes.snapshot")
        bus._notify(str(uuid4()), "assignments")
        bus._notify(node, "assignments")
        assert decode(await asyncio.wait_for(anext(combined), 1), "assignments.changed") == {}
        await combined.aclose()
        feed = sse._events(None, None, node)
        initial = await anext(feed)
        assert "never_expose" not in initial
        assert not decode(initial, "nodes.snapshot")["observations"][0]["wss_fresh"]
        receipt = datetime.now(UTC)
        await registry.record_heartbeat(node, {"last_seen_at": receipt, "agent_version": "v1",
                                               "machine_metrics": {"cpu_percent": 23.5, "load_1": 0.7}})
        assert not next(iter(bus._listeners)).ready.is_set()
        await registry.commit()
        update = decode(await asyncio.wait_for(anext(feed), 2), "nodes.changed")
        assert update["observations"][0]["wss_fresh"]
        assert update["nodes"][0]["node_version"] == "v1"
        assert datetime.fromisoformat(update["observations"][0]["machine_metrics_received_at"]) == receipt
        assert update["observations"][0]["cpu_percent"] == 23.5
        assert "_panel_received_at" not in update["nodes"][0]["machine_metrics"]
        await registry.write_status(node, "revoked")
        await registry.commit()
        assert not decode(await anext(feed), "nodes.changed")["observations"][0]["wss_fresh"]
        await feed.aclose()
        assert not bus._listeners
        resumed = sse._events(None, None, node)
        assert decode(await anext(resumed), "nodes.snapshot")["nodes"][0]["status"] == "revoked"
        await resumed.aclose()


@pytest.mark.asyncio
async def test_silence_rechecks_only_expired_nodes_without_browser_polling():
    state = sse.Presence(None)
    now = datetime.now(UTC)
    state.record({"observations": [
        {"node_uuid": "expired", "wss_fresh": True, "last_seen_at": now - timedelta(seconds=91)},
        {"node_uuid": "active", "wss_fresh": True, "last_seen_at": now},
    ]}, None)
    with bus.subscribe(None) as reader:
        assert await asyncio.wait_for(state.wait(reader), 1) == {"expired"}
        state.record({"observations": []}, {"expired"})
        assert set(state.expires) == {"active"}


@pytest.mark.asyncio
async def test_worker_sync_sends_only_identity_and_coalesces_bursts(monkeypatch):
    node = str(uuid4())
    publish = AsyncMock()
    monkeypatch.setattr(bus.router, "publish", publish)
    with bus.subscribe(node) as reader:
        await bus.registration_changed(node)
        assert await reader.changes(0) == {node}
        topic, data = publish.await_args.args
        assert topic is MessageTopic.NODE_PRESENCE and set(data) == {"node_uuid", "origin"}
        await bus.receive_presence(data)
        await bus.receive_presence({"node_uuid": str(uuid4()), "origin": "other"})
        assert await reader.changes(0) == set()
        for _ in range(10):
            await bus.receive_presence({"node_uuid": node, "origin": "other"})
        assert await reader.changes(0) == {node}
        publish.side_effect = OSError()
        await bus.registration_changed(node)
        assert await reader.changes(0) == {node}


@pytest.mark.asyncio
async def test_stream_requires_permissions_and_closes_on_revocation(tmp_path, monkeypatch):
    actor = SimpleNamespace(is_owner=False, role=None, is_limited=False)
    async with node_http(tmp_path, actor=actor) as client:
        assert (await client.get("/api/node-registry/presence")).status_code == 403
    monkeypatch.setattr(sse, "_REAUTHORIZE", 0)
    monkeypatch.setattr(sse, "_authorized", AsyncMock(return_value=False))
    async with node_http(tmp_path) as client:
        response = await client.get("/api/node-registry/presence")
        assert response.status_code == 200 and not response.content
        assert response.headers["content-type"].startswith("text/event-stream")
        assert response.headers["x-accel-buffering"] == "no"
        assert "no-store" in response.headers["cache-control"]


def test_scoped_presence_invalidates_only_changed_inventories(monkeypatch):
    monkeypatch.setattr(sse.inventories, "revisions", {"xray": "previous"})
    detail = sse.Presence(str(uuid4()))
    fleet = sse.Presence(None)
    assert detail.changed_catalogs() == []
    sse.inventories.revisions["blazecore"] = "first"
    assert detail.changed_catalogs() == ["blazecore"]
    assert detail.changed_catalogs() == []
    sse.inventories.revisions["xray"] = "next"
    assert detail.changed_catalogs() == ["xray"]
    assert fleet.changed_catalogs() == []
