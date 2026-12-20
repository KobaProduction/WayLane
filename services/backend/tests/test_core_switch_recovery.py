"""Durable switches on isolated SQLite and PostgreSQL fixtures."""

from datetime import UTC, datetime
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
import pytest_asyncio
from fastapi import HTTPException
from sqlalchemy import delete, insert, select, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.blazecore_control.domain.official import OfficialRelease, encode_official_config
from app.core_configs_catalog.adapters.server_assignments import server_assignments
from app.core_runtime.adapters import node_commands as runtime, switching
from app.db.base import Base
from app.db.models import CoreConfig, CoreType
from app.node_core_results.adapters import SQLResultStore
from app.node_core_results.application import accept_result
from app.node_core_results.domain import CoreResult
from app.routers.node_core_runtime_http import SwitchRequest, switch_core
from tests.test_core_runtime_commands import artifact, complete, register, report, saved_blaze_target, stage_receipt


@pytest_asyncio.fixture
async def session(tmp_path):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path}/switch.db")
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        async with async_sessionmaker(engine, expire_on_commit=False)() as db:
            yield db
    finally:
        await engine.dispose()


async def setup_xray(db, *, disabled=True, pinned=True, same=True):
    node = await register(db)
    now = datetime.now(UTC)
    config = {
        "inbounds": [{"tag": "managed", "port": 30101, "protocol": "vless", "settings": {"clients": []}}],
        "outbounds": [{"tag": "direct", "protocol": "freedom"}],
    }
    core = CoreConfig(name="original", config=config, type=CoreType.xray)
    target = core if same else CoreConfig(name="replacement", config=config, type=CoreType.xray)
    db.add_all([core, target])
    await db.flush()
    state = "disabled" if disabled else "running"
    await db.execute(insert(runtime.xray).values(
        node_uuid=node, generation=1, applied_generation=1, runtime_status=state,
        source_core_id=core.id, config=config, action="deploy", updated_at=now, reported_at=now,
        image_version=artifact()["version"], release_install_image=artifact()["image"] if pinned else None,
    ))
    await db.execute(insert(runtime.managed).values(node_uuid=node, inbound_tag="managed", created_at=now))
    await db.commit()
    source = {"engine": "xray", "generation": 1, "status": state, "config_id": str(core.id)}
    body = SwitchRequest(request_id=uuid4(), source=source, target={"engine": "xray", "expected_generation": 1},
                         config={"id": target.id})
    return node, body


async def staged(db, node, body, *, same_version):
    if same_version:
        result = await switch_core(UUID(node), body, db=db)
    else:
        result = await switching.start(db, node, "xray", 1, artifact(), body.source.model_dump(),
                                       body.config.model_dump(mode="json"))
    assert result["status"] == "staging"
    await stage_receipt(db, node, artifact())
    await switching.advance(db, node)
    assert (await switching.current(db, node))["status"] == "stopping"


async def fail_install(db, node):
    command, = await runtime.claim(db, node)
    assert command["operation"] == "install"
    failure = SimpleNamespace(core_id="xray/default", operation="install", generation=3, status="error")
    await runtime.receive_result(db, node, failure, {"operation_id": command["operation_id"]})
    await switching.advance(db, node)
    assert (await switching.current(db, node))["status"] == "removing"


async def disabled_xray(db, scenario):
    node, body = await setup_xray(db, same=scenario == "preserve")
    await staged(db, node, body, same_version=scenario != "preserve")
    await report(db, node, runtime.xray, "stopped")
    if scenario == "rollback":
        await fail_install(db, node)
        await complete(db, node, "xray", "reset", 4)
        await switching.advance(db, node)
        assert (await switching.current(db, node))["status"] == "restored"
        row, = await server_assignments(db)
        assert row["runtime_status"] == "disabled" and row["reinstall_required"]
        assert row["config_id"] == body.source.config_id
        assert await runtime.claim(db, node) == []
        late = CoreResult(node, "xray", "xray/default", 4, "running", "")
        assert not await accept_result(SQLResultStore(db), late)
    else:
        await complete(db, node, "xray", "install", 3)
        await switching.advance(db, node)
        assert (await switching.current(db, node))["status"] == "configuring"
        assert (await runtime._row(db, runtime.xray, node))["source_core_id"] == body.config.id
        if scenario == "preserve":
            assert await db.scalar(select(runtime.managed.c.inbound_tag)) == "managed"
        await report(db, node, runtime.xray, "running")
        assert (await switching.current(db, node))["status"] == "ok"
    if scenario != "replace":
        assert await db.scalar(select(runtime.managed.c.inbound_tag)) == "managed"


@pytest.mark.asyncio
@pytest.mark.parametrize("scenario", ["preserve", "replace", "rollback"])
async def test_disabled_xray(session, scenario):
    await disabled_xray(session, scenario)


@pytest.mark.asyncio
async def test_detached_reenable_uses_confirmed_reset_without_resending_stop(session):
    db = session
    await disabled_xray(db, "rollback")
    row, = await server_assignments(db)
    node = row["node_uuid"]
    body = SwitchRequest(
        request_id=uuid4(), target={"engine": "xray", "expected_generation": 4},
        source={"engine": "xray", "status": "disabled", "generation": 4, "config_id": row["config_id"]},
        config={"id": int(row["config_id"])},
    )
    await switch_core(UUID(node), body, db=db)
    await stage_receipt(db, node, artifact())
    await switching.advance(db, node)
    assert (await switching.current(db, node))["status"] == "installing"
    await complete(db, node, "xray", "install", 5)
    await switching.advance(db, node)
    await report(db, node, runtime.xray, "running")
    assert (await switching.current(db, node))["status"] == "ok"
    assert await db.scalar(select(runtime.managed.c.inbound_tag)) == "managed"


@pytest.mark.asyncio
async def test_invalidated_tags_cannot_confirm_switch(session):
    db = session
    node, body = await setup_xray(db)
    await staged(db, node, body, same_version=False)
    await report(db, node, runtime.xray, "stopped")
    await complete(db, node, "xray", "install", 3)
    await switching.advance(db, node)
    await db.execute(delete(runtime.managed))
    await report(db, node, runtime.xray, "running")
    assert (await switching.current(db, node))["status"] == "removing"


@pytest.mark.asyncio
async def test_expiry_during_revalidation_cannot_issue_late_stop(session, monkeypatch):
    db = session
    node, body = await setup_xray(db)
    result = await switch_core(UUID(node), body, db=db)
    await stage_receipt(db, node, artifact())
    original = switching.switch_config.preflight

    async def delayed(*args):
        await original(*args)
        monkeypatch.setattr(switching, "time", lambda: result["expires_at"] + 1)

    monkeypatch.setattr(switching.switch_config, "preflight", delayed)
    await switching.advance(db, node)
    assert (await switching.current(db, node))["status"] == "error"
    row = await runtime._row(db, runtime.xray, node)
    assert row["generation"] == 1 and row["runtime_status"] == "disabled"


@pytest.mark.asyncio
async def test_missing_rollback_pin_rejected_before_staging(session):
    db = session
    node, body = await setup_xray(db, pinned=False)
    with pytest.raises(HTTPException) as rejected:
        await switch_core(UUID(node), body, db=db)
    assert rejected.value.status_code == 409 and rejected.value.detail == {"code": "rollback_unavailable"}
    with pytest.raises(runtime.Conflict, match="rollback_unavailable"):
        await switching.start(db, node, "xray", 1, artifact(), body.source.model_dump(), None)
    assert await runtime.claim(db, node) == []
    assert (await runtime._row(db, runtime.xray, node))["runtime_status"] == "disabled"


async def expire_step(db, node, phase):
    assert (await switching.current(db, node))["status"] == phase
    await db.execute(update(runtime.commands).where(runtime._key(node, "switch")).values(expires_at=0))
    await db.commit()
    await switching.advance(db, node)
    assert (await switching.current(db, node))["status"] == "recovery_failed"
    assert not await switching.advance(db, node)


@pytest.mark.asyncio
@pytest.mark.parametrize("phase", ["stopping", "removing", "reinstalling", "restoring"])
async def test_timeout_fences_late_recovery(session, phase):
    db = session
    node, body = await setup_xray(db, disabled=False)
    await staged(db, node, body, same_version=False)
    if phase != "stopping":
        await report(db, node, runtime.xray, "stopped")
        await fail_install(db, node)
    if phase in ("reinstalling", "restoring"):
        await complete(db, node, "xray", "reset", 4)
        await switching.advance(db, node)
    if phase == "restoring":
        await complete(db, node, "xray", "install", 5)
        await switching.advance(db, node)
    commands = await runtime.claim(db, node)
    await expire_step(db, node, phase)
    row = await runtime._row(db, runtime.xray, node)
    assert row["runtime_status"] == "error" and row["last_error"] == "switch_timeout"
    if commands:
        command, = commands
        late = SimpleNamespace(core_id="xray/default", operation=command["operation"],
                               generation=command["generation"], status="ok")
        await runtime.receive_result(db, node, late, {"operation_id": command["operation_id"], **artifact()})
    else:
        late = CoreResult(node, "xray", "xray/default", row["generation"], "stopped", "")
        assert not await accept_result(SQLResultStore(db), late)
    assert (await runtime._row(db, runtime.xray, node))["last_error"] == "switch_timeout"
    assert await runtime.claim(db, node) == []


async def disabled_blaze(db, monkeypatch):
    from cryptography.fernet import Fernet

    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    node = await register(db)
    now = datetime.now(UTC)
    config = await saved_blaze_target(db, node)
    image = {"version": "0.33", "image": "ghcr.io/kobaproduction/blazecore@sha256:" + "a" * 64}
    old = OfficialRelease("gh:1", "v0.33", "d" * 40)
    await db.execute(insert(runtime.blaze).values(node_uuid=node, generation=2, applied_generation=2,
                     action="deploy", image=image["image"], config=encode_official_config(old), runtime_status="disabled",
                     updated_at=now, reported_at=now))
    await db.commit()
    source = {"engine": "blazecore", "generation": 2, "status": "disabled"}
    body = SwitchRequest(request_id=uuid4(), source=source, target={"engine": "blazecore", "expected_generation": 2},
                         config=config)
    await switch_core(UUID(node), body, db=db)
    await stage_receipt(db, node, image)
    await switching.advance(db, node)
    await report(db, node, runtime.blaze, "stopped")
    await report(db, node, runtime.blaze, "error")
    await report(db, node, runtime.blaze, "stopped")
    assert (await switching.current(db, node))["status"] == "restored"
    row, = await server_assignments(db)
    assert row["runtime_status"] == "disabled" and row["reinstall_required"] and row["core_version"] == "0.33"
    assert await runtime.claim(db, node) == []
    late = CoreResult(node, "blazecore", "blazecore/default", row["generation"], "error", "")
    assert not await accept_result(SQLResultStore(db), late)


@pytest.mark.asyncio
async def test_disabled_blaze(session, monkeypatch):
    await disabled_blaze(session, monkeypatch)


async def blocked_blaze_edits(db, node, config):
    from app.blazecore_usage.adapters import lock_running_blaze
    from app.routers import node_registry as api
    from app.routers.saved_core_configs import PrepareApply, prepare_assignment

    profile = api.BlazeProfileInput(expected_generation=1, expected_revision=2)
    access = api.BlazeGroupInput(expected_generation=1, group_id=None)
    native = api.BlazeNativeEditorInput(expected_generation=1, expected_revision=2, entries=[])
    stop = api.BlazeDesiredInput(expected_generation=1, action="stop")
    plan = PrepareApply(node_uuid=node, expected_generation=1, expected_profile_revision=2,
                        expected_config_revision=config["revision"])
    for endpoint, key, body in (
        (api.set_blazecore_profile, node, profile),
        (api.set_blazecore_access, node, access),
        (api.update_blazecore_native_editor, node, native),
        (api.set_desired_blazecore, node, stop),
        (prepare_assignment, config["id"], plan),
    ):
        with pytest.raises(HTTPException) as rejected:
            await endpoint(UUID(key), body, db=db)
        assert rejected.value.status_code == 409
        await db.rollback()
    # Internal WSS receipts must still see the current generation.
    assert await lock_running_blaze(db, node, 1)
    row = await runtime._row(db, runtime.profiles, node)
    assert row["revision"] == row["applied_revision"] == 2 and row["status"] == "applied"
    await db.rollback()


async def blaze_write_exclusion(db, monkeypatch):
    from cryptography.fernet import Fernet

    from app.routers import node_registry as api

    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    node = await register(db)
    config = await saved_blaze_target(db, node)
    now = datetime.now(UTC)
    old = OfficialRelease("gh:1", "v0.33", "d" * 40)
    await db.execute(insert(runtime.blaze).values(
        node_uuid=node, generation=1, applied_generation=1, runtime_status="running", action="deploy",
        image="ghcr.io/kobaproduction/blazecore@sha256:" + "a" * 64, config=encode_official_config(old),
        updated_at=now, reported_at=now,
    ))
    await db.execute(insert(runtime.profiles).values(
        node_uuid=node, generation=1, revision=2, applied_revision=2, status="applied",
        ports={}, updated_at=now, reported_at=now,
    ))
    await db.commit()
    await runtime.enqueue(db, node, "blazecore", "disable", 1)
    await blocked_blaze_edits(db, node, config)
    sent, = await runtime.claim(db, node)
    assert sent["request"] == {"revision": 2}
    await db.execute(update(runtime.commands).where(runtime._key(node, "disable")).values(expires_at=0))
    await db.commit()
    await blocked_blaze_edits(db, node, config)
    ack = SimpleNamespace(core_id="blazecore/default", operation="disable", generation=1, status="ok")
    await runtime.receive_result(db, node, ack, {"operation_id": sent["operation_id"]})
    await runtime.enqueue(db, node, "blazecore", "enable", 1)
    await complete(db, node, "blazecore", "enable")
    source = {"engine": "blazecore", "generation": 1, "status": "running", "profile_revision": 2}
    await switching.start(db, node, "xray", 0, artifact(), source, None)
    await blocked_blaze_edits(db, node, config)
    await stage_receipt(db, node, artifact(), ok=False)
    await switching.advance(db, node)
    body = api.BlazeProfileInput(expected_generation=1, expected_revision=2)
    changed = await api.set_blazecore_profile(UUID(node), body, db=db)
    assert changed["revision"] == 3


@pytest.mark.asyncio
async def test_blaze_writes_during_power_and_switch(session, monkeypatch):
    await blaze_write_exclusion(session, monkeypatch)


@pytest.mark.postgres
@pytest.mark.asyncio
@pytest.mark.parametrize("scenario", ["preserve", "rollback", "blaze", "blaze_edits"])
async def test_disabled_postgres(postgres_engine, scenario, monkeypatch):
    async with postgres_engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    async with async_sessionmaker(postgres_engine, expire_on_commit=False)() as db:
        if scenario == "blaze_edits":
            return await blaze_write_exclusion(db, monkeypatch)
        if scenario == "blaze":
            return await disabled_blaze(db, monkeypatch)
        await disabled_xray(db, scenario)


@pytest.mark.asyncio
async def test_running_xray_switch_owns_both_version_and_profile(session, monkeypatch):
    db = session
    node, initial = await setup_xray(db, disabled=False, same=False)
    await db.execute(update(runtime.xray).where(runtime.xray.c.node_uuid == node).values(
        image_version="26.10.20", release_install_image="ghcr.io/xtls/xray-core@sha256:" + "b" * 64,
    ))
    await db.commit()
    target = {"engine": "xray", "expected_generation": 1, "release_id": "gh:9", "catalog_revision": "f" * 64}
    body = SwitchRequest(request_id=uuid4(), source=initial.source, target=target, config={"id": str(initial.config.id)})

    async def verified(identifier, revision, *, preparing):
        assert preparing and identifier == target["release_id"] and revision == target["catalog_revision"]
        return SimpleNamespace(**artifact())

    monkeypatch.setattr("app.routers.node_core_runtime_http.verified_xray", verified)
    result = await switch_core(UUID(node), body, db=db)
    assert result["status"] == "staging" and result["version"] == artifact()["version"]
    original, = await server_assignments(db)
    assert original["config_id"] == body.source.config_id and original["core_version"] == "26.10.20"
    await stage_receipt(db, node, artifact())
    await switching.advance(db, node)
    await report(db, node, runtime.xray, "stopped")
    await complete(db, node, "xray", "install", 3)
    await switching.advance(db, node)
    assert (await switching.current(db, node))["status"] == "configuring"
    await report(db, node, runtime.xray, "running")
    assert (await switching.current(db, node))["status"] == "ok"
    current, = await server_assignments(db)
    assert current["config_id"] == str(body.config.id) != body.source.config_id
    assert current["core_version"] == artifact()["version"]
