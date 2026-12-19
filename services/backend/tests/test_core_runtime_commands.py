"""Node command delivery and receipt checks against an isolated database."""

import asyncio
from datetime import UTC, datetime
from types import SimpleNamespace
from uuid import uuid4

import pytest
from pydantic import ValidationError
from sqlalchemy import insert, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core_configs_catalog.adapters.server_assignments import server_assignments
from app.core_runtime.adapters import node_commands as runtime
from app.db.base import Base
from app.db.models import node_agent_registrations
from app.models.node_telemetry import Heartbeat
from app.routers.node_registry import create_classic_node


async def register(db):
    node = (await create_classic_node(db=db, _=object()))["node_uuid"]
    caps = [runtime.CAPABILITY, "xray.protobuf.binary", "xray.official-release-install.v1",
            "xray.official-release-observe.v1", "blazecore.private-socks.v1", "blazecore.management.v1",
            "blazecore.official-image.v1", "blazecore.release-selection.v1"]
    await db.execute(update(node_agent_registrations).where(node_agent_registrations.c.node_uuid == node).values(
        status="approved", capabilities=caps, last_seen_at=datetime.now(UTC)))
    await db.commit()
    return node


def artifact():
    return {"version": "26.10.31", "image": "ghcr.io/xtls/xray-core@sha256:" + "a" * 64}


async def complete(db, node, engine, action, generation=1):
    command, = await runtime.claim(db, node)
    assert await runtime.claim(db, node) == []
    receipt = SimpleNamespace(core_id=engine + "/default", operation=action, generation=generation, status="ok")
    body = {"operation_id": command["operation_id"]}
    if action == "install":
        body.update(artifact())
        with pytest.raises(ValueError):
            await runtime.receive_result(db, node, receipt, {**body, "version": "wrong"})
    if action == "logs":
        with pytest.raises(ValueError):
            await runtime.receive_result(db, node, receipt, {**body, "events": [{"message": "raw"}]})
        body.update(events=[{"level": "info", "event": "started", "time": "2026-10-12T10:00:00Z"}])
    await runtime.receive_result(db, node, receipt, body)
    assert (await runtime.lookup(db, node, action, command["operation_id"]))["status"] == "ok"


async def exercise(db, engine):
    node = await register(db)
    if engine == "blazecore":
        with pytest.raises(runtime.Conflict):
            await runtime.enqueue(db, node, engine, "install", 0, {})
        await db.rollback()
        now = datetime.now(UTC)
        await db.execute(insert(runtime.blaze).values(
            node_uuid=node, action="deploy", generation=1, applied_generation=1, runtime_status="running",
            image="ghcr.io/arthurkoba/blazecore@sha256:" + "b" * 64, updated_at=now, reported_at=now))
        await db.commit()
        for action in ("restart", "logs"):
            await runtime.enqueue(db, node, engine, action, 1)
            await complete(db, node, engine, action)
        return
    selected = artifact()
    await runtime.enqueue(db, node, engine, "install", 0, selected)
    assert (await server_assignments(db))[0]["core_version"] is None
    with pytest.raises(runtime.Conflict):
        await runtime.enqueue(db, node, engine, "restart", 1)
    await complete(db, node, engine, "install")
    row, = await server_assignments(db)
    assert row["core_version"] == selected["version"] and row["config_id"] is None
    for action in ("restart", "logs"):
        await runtime.enqueue(db, node, engine, action, 1)
        await complete(db, node, engine, action)
    if engine == "xray":
        await runtime.enqueue(db, node, engine, "reset", 1)
        await complete(db, node, engine, "reset", 2)
        assert (await server_assignments(db))[0]["runtime_status"] == "stopped"


@pytest.mark.parametrize("engine", ["xray", "blazecore"])
def test_install_before_profile(tmp_path, engine):
    async def run():
        database = create_async_engine(f"sqlite+aiosqlite:///{tmp_path}/runtime.db")
        try:
            async with database.begin() as conn:
                await conn.run_sync(Base.metadata.create_all)
            async with async_sessionmaker(database, expire_on_commit=False)() as db:
                await exercise(db, engine)
        finally:
            await database.dispose()

    asyncio.run(run())


def test_versions_and_address_families_are_separate():
    metrics = {
        "agent_version": "0.1.0-dev.20261219.1", "hostname": "test", "os": "linux", "arch": "amd64",
        "cpu_logical_count": 1, "memory_total_bytes": 1, "memory_available_bytes": 1,
        "disk_total_bytes": 1, "disk_free_bytes": 1, "load_1": 0.1, "uptime_seconds": 1,
        "internal_ips": ["192.168.65.3", "fd00::3", "192.168.65.3"],
    }
    data = {"node_uuid": uuid4(), "node_version": "0.1.0-dev.20261219.2",
            "reported_ipv4": "1.1.1.1", "machine_metrics": metrics}
    body = Heartbeat(**data)
    assert body.machine_metrics.internal_ips == ["192.168.65.3", "fd00::3"]
    assert body.machine_metrics.agent_version != body.node_version
    for invalid in ("1.1.1.1", "127.0.0.1", "fe80::a", "::", "invalid"):
        with pytest.raises(ValidationError):
            Heartbeat(**{**data, "machine_metrics": {**metrics, "internal_ips": [invalid]}})
