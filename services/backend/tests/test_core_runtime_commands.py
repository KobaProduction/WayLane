"""Node command delivery and receipt checks against an isolated database."""

import asyncio
from datetime import UTC, datetime
from types import SimpleNamespace
from uuid import uuid4

import pytest
from pydantic import ValidationError
from sqlalchemy import insert, select, update
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.blazecore_control.domain.official import OfficialRelease, encode_official_config
from app.core_configs_catalog.adapters.server_assignments import server_assignments
from app.core_runtime.adapters import node_commands as runtime, switching
from app.db.base import Base
from app.db.models import CoreConfig, CoreType, Group, node_agent_blazecore_groups as groups, node_agent_registrations
from app.models.node_telemetry import Heartbeat
from app.routers.node_registry import create_classic_node
from tests.database import isolated_engine


async def register(db):
    node = (await create_classic_node(db=db, _=object()))["node_uuid"]
    caps = [runtime.CAPABILITY, runtime.PREPARE, runtime.PREPARE_CONFIG, runtime.POWER, "xray.protobuf.binary", "xray.official-release-install.v1",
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
        pending = await runtime.unconfirmed_install(db, node)
        assert pending["operation_id"] == command["operation_id"]
        body.update(artifact())
        with pytest.raises(ValueError):
            await runtime.receive_result(db, node, receipt, {**body, "version": "wrong"})
    if action == "logs":
        with pytest.raises(ValueError):
            await runtime.receive_result(db, node, receipt, {**body, "events": [{"message": "raw"}]})
        body.update(events=[{"level": "info", "event": "started", "time": "2026-10-12T10:00:00Z"}])
    await runtime.receive_result(db, node, receipt, body)
    assert (await runtime.lookup(db, node, action, command["operation_id"]))["status"] == "ok"


async def exercise_power(db, node, engine):
    before, = await server_assignments(db)
    await runtime.enqueue(db, node, engine, "disable", 1)
    with pytest.raises(runtime.Conflict, match="command_pending"):
        await runtime.enqueue(db, node, engine, "restart", 1)
    await db.rollback()
    await complete(db, node, engine, "disable")
    paused, = await server_assignments(db)
    assert paused["runtime_status"] == "disabled"
    assert paused["core_version"] == before["core_version"]
    assert paused["action"] == before["action"] and paused["config_id"] == before["config_id"]
    with pytest.raises(runtime.Conflict):
        await runtime.enqueue(db, node, engine, "restart", 1)
    await db.rollback()
    await runtime.enqueue(db, node, engine, "enable", 1)
    await complete(db, node, engine, "enable")
    after, = await server_assignments(db)
    assert after["runtime_status"] == "running" and after["generation"] == before["generation"]


async def stage_xray(db, node: str):
    choice = {"release_id": "gh:18", "catalog_revision": "a" * 64}
    request = {**artifact(), "review": {"choice": choice}}
    before = await server_assignments(db)
    for version, status in (("wrong", "error"), (request["version"], "ok")):
        queued = await runtime.enqueue(db, node, "xray", "prepare", 0, request)
        assert not await runtime.prepared_release(db, node, "xray", 0, choice)
        command, = await runtime.claim(db, node)
        assert command["generation"] == 1 and command["operation_id"] == queued["operation_id"]
        receipt = SimpleNamespace(core_id="xray/default", operation="prepare", generation=1, status="ok")
        body = {"operation_id": queued["operation_id"], **artifact(), "version": version}
        await runtime.receive_result(db, node, receipt, body)
        assert (await runtime.lookup(db, node, "prepare", queued["operation_id"]))["status"] == status
        assert await server_assignments(db) == before
    assert await runtime.prepared_release(db, node, "xray", 0, choice) == request
    assert not await runtime.prepared_release(db, node, "xray", 0, {**choice, "release_id": "gh:19"})
    assert not await runtime.prepared_release(db, node, "xray", 2, choice)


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
        await exercise_power(db, node, engine)
        await stage_xray(db, node)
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
    assert await runtime.unconfirmed_install(db, node) is None
    row, = await server_assignments(db)
    assert row["core_version"] == selected["version"] and row["config_id"] is None
    await exercise_power(db, node, engine)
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
        database = isolated_engine()
        try:
            async with database.begin() as conn:
                await conn.run_sync(Base.metadata.create_all)
            async with async_sessionmaker(database, expire_on_commit=False)() as db:
                await exercise(db, engine)
        finally:
            await database.dispose()

    asyncio.run(run())


def test_latency_targets_applied_generation_and_correlates_tags(tmp_path):
    async def run():
        database = isolated_engine()
        try:
            async with database.begin() as conn:
                await conn.run_sync(Base.metadata.create_all)
            async with async_sessionmaker(database, expire_on_commit=False)() as db:
                await exercise_latency(db)
        finally:
            await database.dispose()

    asyncio.run(run())


async def exercise_latency(db):
    node = await register(db)
    request = {"config_id": "71", "source_revision": None, "tags": ["direct", "missing"], "timeout": 5}
    with pytest.raises(runtime.Conflict, match="latency_unsupported"):
        await runtime.enqueue(db, node, "xray", "latency", 1, request)
    await db.rollback()
    caps = await db.scalar(select(node_agent_registrations.c.capabilities))
    await db.execute(update(node_agent_registrations).values(capabilities=[*caps, "core.latency.v1"]))
    await db.commit()
    await runtime.enqueue(db, node, "xray", "install", 0, artifact())
    await complete(db, node, "xray", "install")
    with pytest.raises(runtime.Conflict, match="configuration_changed"):
        await runtime.enqueue(db, node, "xray", "latency", 1, request)
    await db.rollback()
    core = CoreConfig(name="latency", config=runtime.BOOTSTRAP, type=CoreType.xray)
    db.add(core)
    await db.flush()
    request["config_id"] = str(core.id)
    await db.execute(update(runtime.xray).values(source_core_id=core.id))
    await db.commit()
    queued = await runtime.enqueue(db, node, "xray", "latency", 1, request)
    command, = await runtime.claim(db, node)
    assert command["request"] == {"tags": request["tags"], "timeout": 5}
    receipt = SimpleNamespace(core_id="xray/default", operation="latency", generation=1, status="ok")
    body = {"operation_id": queued["operation_id"]}
    for delays in [[1], [1.1, 0], ["secret", 0], [True, 4], [90000, -1]]:
        with pytest.raises(ValueError):
            await runtime.receive_result(db, node, receipt, {**body, "delays": delays})
    await runtime.receive_result(db, node, receipt, {**body, "delays": [23.0, 0]})
    result = await runtime.lookup(db, node, "latency", queued["operation_id"])
    assert result["events"] == [{"tag": "direct", "delay_ms": 23}, {"tag": "missing", "delay_ms": None}]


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


@pytest.mark.asyncio
async def test_progress_stream_is_scoped_and_never_relays_arbitrary_node_payloads():
    from app.nats import node_presence as bus
    from app.routers.node_core_runtime_http import _progress_stream

    node = str(uuid4())
    stream = _progress_stream(None, None, node)
    assert "core.ready" in await anext(stream)
    await bus.core_progress(str(uuid4()), "blazecore", 2, "stopping")
    await bus.core_progress(node, "xray", 0, "verifying")
    await bus.core_progress(node, "xray", 1, "raw-docker-output")
    await bus.core_progress(node, "xray", 1, "pulling")
    await bus.receive_presence({"node_uuid": node, "channel": "progress", "progress": {
        "stage": "starting", "engine": "xray", "generation": 1,
    }})
    first, second = await anext(stream), await anext(stream)
    assert "core.progress" in first and "pulling" in first and "starting" in second
    await stream.aclose()
    assert node not in bus._progress


@pytest.mark.postgres
@pytest.mark.asyncio
@pytest.mark.parametrize("engine", ["xray", "blazecore"])
async def test_postgres_install_recovery_after_missing_receipt(postgres_engine, engine):
    async with postgres_engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    async with async_sessionmaker(postgres_engine, expire_on_commit=False)() as db:
        await exercise(db, engine)


async def stage_receipt(db, node, image, ok=True):
    command, = await runtime.claim(db, node)
    assert command["operation"] == "prepare"
    receipt = SimpleNamespace(core_id=command["engine"] + "/default", operation="prepare",
                              generation=command["generation"], status="ok" if ok else "error")
    await runtime.receive_result(db, node, receipt, {"operation_id": command["operation_id"], **image})


async def report(db, node, table, status):
    await db.execute(update(table).where(table.c.node_uuid == node).values(
        applied_generation=table.c.generation, runtime_status=status, reported_at=datetime.now(UTC)))
    await db.commit()
    await switching.advance(db, node)


async def saved_blaze_target(db, node):
    from app.core_editor_draft import adapters as draft_editor
    from tests.test_node_blazecore_swap import MODERN

    row = await runtime._row(db, node_agent_registrations, node)
    caps = sorted(set(row["capabilities"]).union(MODERN))
    await db.execute(update(node_agent_registrations).where(node_agent_registrations.c.node_uuid == node).values(capabilities=caps))
    await db.commit()
    document = await draft_editor.update_saved_editor_document(
        db, "new", 1, name="Switch", inbound_changes=[{
            "operation": "local_proxy_create", "name": "local-qa", "kind": "socks",
            "port": 32081, "username": "fixture", "password": "private-credential",
        }],
    )
    return {"id": document["id"], "revision": document["revision"]}


async def assert_preview_protected(db, node, config, switch):
    from uuid import UUID

    from fastapi import HTTPException

    from app.core_configs_catalog.adapters import apply_plan
    from app.db.core_occupancy import switch_owner, switching as occupied
    from app.routers.saved_core_configs import PrepareApply, prepare_assignment

    request = PrepareApply(node_uuid=node, expected_generation=switch["request"]["target"], expected_profile_revision=0,
                           expected_config_revision=config["revision"])
    with pytest.raises(HTTPException) as rejected:
        await prepare_assignment(UUID(config["id"]), request, db=db)
    assert rejected.value.status_code == 409
    await db.rollback()
    assert await occupied(db, node)
    with switch_owner(db, str(uuid4())):
        assert await occupied(db, node)
    with switch_owner(db, switch["operation_id"]):
        assert not await occupied(db, node)
        await db.rollback()
        assert await occupied(db, node)
    plan = await apply_plan.lookup(db, config["id"], switch["request"]["plan"])
    assert plan["status"] == "checking"


async def apply_saved_target(db, node, config):
    from app.core_configs_catalog.adapters import apply_plan

    switch = await switching.current(db, node)
    assert switch["status"] == "checking"
    assert "private-credential" not in str(switch["request"])
    await assert_preview_protected(db, node, config, switch)
    await apply_plan.receive(db, node, switch["request"]["target"], {
        "operation_id": switch["request"]["plan"], "mode": "swap", "epoch": str(uuid4()),
        "native_generation": "7", "disruptive": False, "sections": ["inbounds"],
        "objects": [{"section": "inbounds", "name": "local-qa", "operation": "added"}],
    })
    await switching.advance(db, node)
    assert (await switching.current(db, node))["status"] == "configuring"
    profile = await runtime._row(db, runtime.profiles, node)
    assert profile["source_config_id"] == config["id"]
    await apply_plan.finish(db, node, profile["generation"], profile["revision"], "applied")
    await db.execute(update(runtime.profiles).where(runtime.profiles.c.node_uuid == node).values(
        status="applied", applied_revision=profile["revision"], reported_at=datetime.now(UTC)))
    await db.commit()
    await switching.advance(db, node)
    assert (await switching.current(db, node))["status"] == "ok"


async def upgrade_with_saved_document(db, node, config):
    current = await runtime._row(db, runtime.profiles, node)
    source = {"engine": "blazecore", "generation": 1, "status": "running", "profile_revision": current["revision"],
              "config_id": config["id"], "source_config_revision": config["revision"]}
    image = {"version": "0.40", "image": "ghcr.io/kobaproduction/blazecore@sha256:" + "c" * 64}
    review = {"choice": {"id": "gh:18"}, "source_sha": "d" * 40}
    await switching.start(db, node, "blazecore", 1, {**image, "review": review}, source, config)
    await stage_receipt(db, node, image)
    await switching.advance(db, node)
    await report(db, node, runtime.blaze, "stopped")
    await report(db, node, runtime.blaze, "running")
    await apply_saved_target(db, node, config)
    applied = await runtime._row(db, runtime.profiles, node)
    assert applied["generation"] == 3 and applied["source_config_revision"] == config["revision"]


async def exercise_switch(db, scenario):
    node = await register(db)
    await runtime.enqueue(db, node, "xray", "install", 0, artifact())
    await complete(db, node, "xray", "install")
    image = {"version": "0.33", "image": "ghcr.io/kobaproduction/blazecore@sha256:" + "a" * 64}
    review = {"choice": {"id": "gh:17"}, "source_sha": "b" * 40}
    source = {"engine": "xray", "generation": 1, "status": "running"}
    config = await saved_blaze_target(db, node) if scenario in ("saved", "version") else None
    result = await switching.start(db, node, "blazecore", 0, {**image, "review": review}, source, config)
    assert result["status"] == "staging" and "request" not in result
    with pytest.raises(runtime.Conflict):
        await runtime.enqueue(db, node, "xray", "disable", 1)
    await db.rollback()
    await stage_receipt(db, node, image, scenario != "reject")
    if scenario == "expire":
        await db.execute(update(runtime.commands).where(runtime.commands.c.operation == "prepare").values(expires_at=0))
        await db.commit()
    await switching.advance(db, node)
    if scenario in ("reject", "expire"):
        assert (await switching.current(db, node))["status"] == "error"
        assert (await server_assignments(db))[0]["runtime_status"] == "running"
        return
    assert (await switching.current(db, node))["status"] == "stopping"
    await report(db, node, runtime.xray, "stopped")
    assert (await switching.current(db, node))["status"] == "installing"
    await report(db, node, runtime.blaze, "error" if scenario == "rollback" else "running")
    if config:
        await apply_saved_target(db, node, config)
        if scenario == "version":
            await upgrade_with_saved_document(db, node, config)
        return
    if scenario == "rollback":
        await report(db, node, runtime.blaze, "stopped")
        await report(db, node, runtime.xray, "running")
        assert (await switching.current(db, node))["status"] == "restored"
        assert (await server_assignments(db))[0]["core_version"] == artifact()["version"]
    else:
        assert (await switching.current(db, node))["status"] == "ok"


@pytest.mark.asyncio
@pytest.mark.parametrize("scenario", ["reject", "expire", "saved", "version", "success", "rollback", "retry", "profile", "xray", "reset", "stale_profile"])
async def test_switch_without_browser(tmp_path, scenario, monkeypatch):
    from cryptography.fernet import Fernet

    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    database = isolated_engine()
    try:
        async with database.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        async with async_sessionmaker(database, expire_on_commit=False)() as db:
            if scenario in ("profile", "xray", "reset", "stale_profile"):
                return await switch_from_blaze(db, scenario)
            if scenario != "retry":
                return await exercise_switch(db, scenario)
            node = await register(db)
            queued = await runtime.enqueue(db, node, "xray", "install", 0, artifact())
            await runtime.claim(db, node)
            failure = SimpleNamespace(core_id="xray/default", operation="install", generation=1, status="error")
            await runtime.receive_result(db, node, failure, {"operation_id": queued["operation_id"]})
            assert (await server_assignments(db))[0]["retry_install"]
            await runtime.enqueue(db, node, "xray", "install", 1, artifact())
            await complete(db, node, "xray", "install", 2)
            assert not (await server_assignments(db))[0].get("retry_install")
    finally:
        await database.dispose()


async def switch_from_blaze(db, scenario):
    node = await register(db)
    now = datetime.now(UTC)
    image = "ghcr.io/kobaproduction/blazecore@sha256:" + "a" * 64
    old = OfficialRelease("gh:1", "v0.33", "d" * 40)
    await db.execute(insert(runtime.blaze).values(node_uuid=node, generation=2, applied_generation=2,
                     action="deploy", image=image, config=encode_official_config(old), runtime_status="running",
                     updated_at=now, reported_at=now))
    await db.execute(insert(Group).values(id=37, name="test group"))
    await db.execute(insert(groups).values(node_uuid=node, generation=2, group_id=37))
    await db.execute(insert(runtime.profiles).values(node_uuid=node, generation=2, revision=3, applied_revision=3,
                     status="applied", ports={}, updated_at=now, reported_at=now))
    await db.commit()
    source = {"engine": "blazecore", "generation": 2, "status": "running", "profile_revision": 3}
    if scenario == "stale_profile":
        with pytest.raises(runtime.Conflict, match="stale_generation"):
            await switching.start(db, node, "xray", 0, artifact(), {**source, "profile_revision": 2}, None)
        assert not await switching.current(db, node)
        return
    if scenario == "profile":
        release = {"image": image, "version": "0.35", "review": {"choice": {"id": "gh:2"}, "source_sha": "b" * 40}}
        await switching.start(db, node, "blazecore", 2, release, source, None)
        await stage_receipt(db, node, release)
        await switching.advance(db, node)
        await report(db, node, runtime.blaze, "stopped")
        await report(db, node, runtime.blaze, "running")
        assert (await switching.current(db, node))["status"] == "installing"
        assert (await runtime._row(db, runtime.profiles, node))["revision"] == 3
        await db.execute(update(runtime.profiles).values(status="applied", applied_revision=2))
        await db.commit()
        await switching.advance(db, node)
        assert (await switching.current(db, node))["status"] == "installing"
        await db.execute(update(runtime.profiles).values(applied_revision=3))
        await db.commit()
        await switching.advance(db, node)
        assert (await switching.current(db, node))["status"] == "ok"
        group = (await db.execute(select(groups))).one()
        assert (group.group_id, group.generation) == (37, 4)
        return
    from tests.test_node_editor_core_deploy import local_socks
    core = CoreConfig(name="target", config=local_socks(), type=CoreType.xray)
    db.add(core)
    await db.commit()
    config = {"id": core.id, "revision": None}
    await switching.start(db, node, "xray", 0, artifact(), source, config)
    staged = await switching.current(db, node)
    assert "accounts" not in str(staged["request"])
    wire = {}
    assert await switching.add_candidate(db, node, {"operation": "prepare", "operation_id": staged["request"]["prepare"]}, wire)
    assert wire["config"] == local_socks()
    await stage_receipt(db, node, artifact())
    await switching.advance(db, node)
    await report(db, node, runtime.blaze, "stopped")
    if scenario == "reset":
        command, = await runtime.claim(db, node)
        failure = SimpleNamespace(core_id="xray/default", operation="install", generation=1, status="error")
        await runtime.receive_result(db, node, failure, {"operation_id": command["operation_id"]})
        await switching.advance(db, node)
        reset, = await runtime.claim(db, node)
        assert reset["operation"] == "reset"
        await runtime.resume_switch_reset(db, node)
        await complete(db, node, "xray", "reset", 2)
        await switching.advance(db, node)
        await db.execute(update(runtime.profiles).values(status="applied", applied_revision=3))
        await db.commit()
        await report(db, node, runtime.blaze, "running")
        assert (await switching.current(db, node))["status"] == "restored"
        return
    await complete(db, node, "xray", "install")
    await switching.advance(db, node)
    assert (await switching.current(db, node))["status"] == "configuring"
    await report(db, node, runtime.xray, "running")
    assert (await switching.current(db, node))["status"] == "ok"
    assert (await server_assignments(db))[0]["config_id"] == str(config["id"])


@pytest.mark.postgres
@pytest.mark.asyncio
@pytest.mark.parametrize("scenario", ["profile", "xray", "reset", "rollback", "saved", "version"])
async def test_switch_postgres(postgres_engine, scenario, monkeypatch):
    from cryptography.fernet import Fernet

    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    async with postgres_engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    async with async_sessionmaker(postgres_engine, expire_on_commit=False)() as db:
        if scenario in ("rollback", "saved", "version"):
            return await exercise_switch(db, scenario)
        await switch_from_blaze(db, scenario)
