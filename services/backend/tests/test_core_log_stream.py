"""Core status and the authenticated per-node log stream."""

import asyncio
from datetime import UTC, datetime
from types import SimpleNamespace
from uuid import uuid4

import pytest
from sqlalchemy import insert, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.blazecore_control.domain import StateConflict, next_generation
from app.blazecore_control.domain.official import OfficialRelease, encode_official_config
from app.core_configs_catalog.adapters.server_assignments import server_assignments
from app.core_runtime.adapters import node_commands as cmd
from app.db.base import Base
from app.node_enrollment.adapters import SQLRegistry
from app.routers import node_core_logs_http as logs
from tests.node_registry_fixture import node_http


@pytest.mark.asyncio
async def test_core_logs_require_permission(tmp_path):
    actor = SimpleNamespace(is_owner=False, role=None, is_limited=False)
    async with node_http(tmp_path, actor=actor) as client:
        path = f"/api/node-registry/nodes/{uuid4()}/runtime/logs/stream"
        assert (await client.get(path + "?engine=blazecore&generation=2")).status_code == 403


@pytest.mark.asyncio
async def test_log_stream_sqlite(tmp_path, monkeypatch):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'logs.db'}", pool_size=1, max_overflow=0)
    try:
        await exercise(engine, async_sessionmaker(engine), monkeypatch)
    finally:
        await engine.dispose()


@pytest.mark.postgres
@pytest.mark.asyncio
async def test_log_stream_postgres(postgres_engine, postgres_sessions, monkeypatch):
    await exercise(postgres_engine, postgres_sessions, monkeypatch)


async def exercise(engine, sessions, monkeypatch):
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    monkeypatch.setattr(logs, "SessionLocal", sessions)
    node = str(uuid4())
    async with sessions() as db:
        await deploy(db, node)
    first = await logs._tail(node, "blazecore", 2)
    assert first == await logs._tail(node, "blazecore", 2)
    async with sessions() as db:
        assert len(await cmd.claim(db, node)) == 1
        message = SimpleNamespace(core_id="blazecore/default", operation="logs", generation=2, status="ok")
        record = {"time": "2026-12-19T23:00:00Z", "level": "info", "event": "management"}
        payload = {"operation_id": first["operation_id"], "events": [record]}
        await cmd.receive_result(db, node, message, payload)
        feed = logs._stream(None, None, node, "blazecore", 2)
        try:
            assert "keepalive" in await anext(feed)
            assert "management" in await asyncio.wait_for(anext(feed), 2)
            record["event"] = "ready"
            await cmd.receive_result(db, node, message, payload)
            assert "ready" in await asyncio.wait_for(anext(feed), 2)
            record["event"] = "unexpected raw line"
            with pytest.raises(ValueError, match="Invalid log event"):
                await cmd.receive_result(db, node, message, payload)
            message.generation = 1
            with pytest.raises(ValueError, match="identity mismatch"):
                await cmd.receive_result(db, node, message, payload)
        finally:
            await feed.aclose()


async def deploy(db, node):
    now = datetime.now(UTC)
    registry = SQLRegistry(db)
    await registry.insert_classic(node, "never_expose", "fixture", now)
    caps = [cmd.BLAZE_CAPABILITY, cmd.BLAZE_MANAGEMENT_CAPABILITY, cmd.OFFICIAL_IMAGE_CAPABILITY,
            cmd.CAPABILITY, "core.logs.v1"]
    await registry.record_heartbeat(node, {"capabilities": caps, "last_seen_at": now})
    release = OfficialRelease("gh:38", "v0.38", "a" * 40)
    image = "ghcr.io/kobaproduction/blazecore@sha256:" + "b" * 64
    failed = {"node_uuid": node, "generation": 1, "action": "deploy", "config": encode_official_config(release),
                  "image": image, "runtime_status": "error", "last_error": "blazecore_apply_failed",
                  "applied_generation": 0, "updated_at": now, "reported_at": now}
    await db.execute(insert(cmd.blaze).values(**failed))
    command = SimpleNamespace(expected_generation=1, action="deploy", release=release)
    assert next_generation(failed, command, 100) == 2
    with pytest.raises(StateConflict):
        next_generation(dict(failed, applied_generation=1), command, 100)
    row, = await server_assignments(db)
    assert row["retry_install"] and row["requested_version"] == "0.38" and row["core_version"] is None
    assert "config" not in row and "image" not in row
    await db.execute(update(cmd.blaze).where(cmd.blaze.c.node_uuid == node).values(
        generation=2, applied_generation=2, runtime_status="running", last_error=None))
    row, = await server_assignments(db)
    assert row["core_version"] == "0.38" and not row["retry_install"]
    await db.commit()
