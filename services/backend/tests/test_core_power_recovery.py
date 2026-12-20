"""Power changes retain the installed generation across a lost WSS receipt."""

from datetime import UTC, datetime
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from google.protobuf.json_format import MessageToDict
from sqlalchemy import insert, select, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core_runtime.adapters import node_commands as runtime
from app.db import Base, subscription_admission
from app.db.models import AdminRole, Subscription
from app.db.subscription_reconcile import subscription_reconcile_deferred as deferred
from app.node_binary_transport import adapters as control
from app.node_binary_transport.adapters import AgentBinarySession, new_message
from app.node_subscription_sync.adapters import SqlManualSync, enqueue_managed_subscription_changes
from app.node_subscription_sync.application import queue_manual_sync
from app.node_subscription_sync.domain import MANUAL_SYNC_CAPABILITY, ManualSyncConflict, ManualSyncRequest
from app.xray_resources.adapters import queue_xray_refresh
from tests.test_node_subscription_manual_scope_http import assert_projected_subjects, configuration, seed_subjects

CAPABILITIES = {
    runtime.CAPABILITY, runtime.POWER, MANUAL_SYNC_CAPABILITY, "xray.protobuf.binary", "xray.official-release-install.v1",
    "xray.official-release-observe.v1", "blazecore.private-socks.v1", "blazecore.management.v1",
    "blazecore.official-image.v1",
}


async def seed(db, engine):
    node, now = str(uuid4()), datetime.now(UTC)
    await db.execute(insert(runtime.registrations).values(
        node_uuid=node, secret_hash="fixture", display_name="Power fixture", agent_version="test",
        capabilities=sorted(CAPABILITIES), created_at=now, last_seen_at=now, status="approved",
    ))
    values = {"node_uuid": node, "generation": 7, "applied_generation": 7, "action": "deploy",
              "runtime_status": "running", "reported_at": now, "updated_at": now}
    if engine == "xray":
        await db.execute(insert(runtime.xray).values(**values, image_version="26.10.21", config=configuration("managed-a")))
        await db.execute(insert(runtime.managed).values(node_uuid=node, inbound_tag="managed-a", created_at=now))
    else:
        await db.execute(insert(runtime.blaze).values(**values, image="ghcr.io/arthurkoba/blazecore@sha256:" + "a" * 64))
    await db.commit()
    return node


async def status(db, node, engine):
    fields = runtime.TABLES[engine].c
    return (await db.execute(select(fields.runtime_status, fields.generation).where(fields.node_uuid == node))).one()


async def command(db, node, operation):
    session = AgentBinarySession(node, "fixture")
    session._session_capabilities = CAPABILITIES
    await session._push_xray(db)
    await session._push_core_commands(db)
    await session._push_blaze_desired(db, CAPABILITIES)
    message = session.outgoing.get_nowait()
    assert message.kind == "core_command" and message.operation == operation
    assert message.generation == 7
    await session._push_core_commands(db)
    assert session.outgoing.empty()
    return MessageToDict(message.payload)


async def recover(db, node, engine, action, original):
    prior = "running" if action == "disable" else "disabled"
    await db.execute(update(runtime.commands).where(runtime.commands.c.operation_id == original).values(expires_at=0))
    await db.commit()
    with pytest.raises(runtime.Conflict, match="command_pending"):
        await runtime.enqueue(db, node, engine, action, 7)
    await db.rollback()
    observed = await command(db, node, "observe_" + action)
    assert observed == {"operation_id": original, "request": {"revision": 0} if engine == "blazecore" else {}}
    receipt = new_message("core_command_result", node, core_id=engine + "/default",
                          generation=7, operation=action, status="ok")
    await runtime.receive_result(db, node, receipt, {"operation_id": str(uuid4())})
    assert await status(db, node, engine) == (prior, 7)
    await runtime.receive_result(db, node, receipt, observed)
    assert await status(db, node, engine) == ("disabled" if action == "disable" else "running", 7)
    assert (await runtime.lookup(db, node, action, original))["status"] == "ok"


async def exercise(db, engine):
    node = await seed(db, engine)
    if engine == "xray":
        _, allowed, revoked = await seed_subjects(db, datetime.now(UTC))
        await db.commit()
    await runtime.enqueue(db, node, engine, "disable", 7)
    if engine == "xray":
        assert await enqueue_managed_subscription_changes(db) == 0
    off = await command(db, node, "disable")
    await recover(db, node, engine, "disable", off["operation_id"])
    if engine == "xray":
        await db.execute(update(Subscription).where(Subscription.uuid == revoked).values(entitlement="suspended"))
        await db.commit()
        assert await enqueue_managed_subscription_changes(db) == 0
        assert await db.scalar(select(deferred.c.node_uuid)) == node
        assert not await queue_xray_refresh(db, node)
        assert await status(db, node, engine) == ("disabled", 7)
    await runtime.enqueue(db, node, engine, "enable", 7)
    on = await command(db, node, "enable")
    if engine == "xray":
        assert on["request"]["managed_inbound_tags"] == ["managed-a"]
        assert_projected_subjects(await db.scalar(select(runtime.xray.c.config)), on["request"]["config"], {allowed})
        assert await db.scalar(select(runtime.commands.c.request).where(runtime.commands.c.operation == "enable")) == {}
    await recover(db, node, engine, "enable", on["operation_id"])
    await runtime.enqueue(db, node, engine, "disable", 7)
    await runtime.claim(db, node)
    late = new_message("core_command_result", node, core_id=engine + "/default", generation=7,
                       operation="disable", status="ok")
    await runtime.receive_result(db, node, late, off)
    assert await status(db, node, engine) == ("running", 7)
    await db.execute(update(runtime.TABLES[engine]).values(generation=8))
    assert [row async for row in runtime.unconfirmed_power(db, node)] == []


@pytest.mark.asyncio
@pytest.mark.parametrize("engine", ["xray", "blazecore"])
async def test_power_recovery(tmp_path, monkeypatch, engine):
    monkeypatch.setattr(subscription_admission, "dev_unpaid_access_enabled", lambda: False)
    database = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'power.db'}")
    try:
        async with database.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        async with async_sessionmaker(database, expire_on_commit=False)() as db:
            await exercise(db, engine)
    finally:
        await database.dispose()


@pytest.mark.postgres
@pytest.mark.asyncio
async def test_postgres_power_recovery(postgres_engine, postgres_sessions, monkeypatch):
    monkeypatch.setattr(subscription_admission, "dev_unpaid_access_enabled", lambda: False)
    async with postgres_engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    async with postgres_sessions() as db:
        role = AdminRole(name="fixture")
        role.id = 0
        db.add(role)
        await exercise(db, "xray")


@pytest.mark.asyncio
async def test_downgrade_cannot_replay_switch_or_timed_out_desired(tmp_path, monkeypatch):
    database = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'downgrade.db'}")
    try:
        async with database.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(database, expire_on_commit=False)
        monkeypatch.setattr(control, "SessionLocal", sessions)
        monkeypatch.setattr(control, "check_agent", AsyncMock())
        async with sessions() as db:
            node = await seed(db, "xray")
            await runtime.queue_locked(db, node, "xray", "switch", 7, {})
            await db.commit()
        session = AgentBinarySession(node, "fixture")
        session._started = True
        session._session_capabilities = CAPABILITIES
        await session.push_desired()
        assert session.outgoing.empty()
        async with sessions() as db:
            await db.execute(update(runtime.commands).values(status="recovery_failed"))
            await db.execute(update(runtime.xray).values(runtime_status="error", last_error="switch_timeout"))
            await db.commit()
        await session.push_desired()
        assert session.outgoing.empty()
    finally:
        await database.dispose()


@pytest.mark.asyncio
async def test_switch_owns_xray_generation_until_terminal_receipt(tmp_path):
    database = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'switch-sync.db'}")
    try:
        async with database.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        async with async_sessionmaker(database, expire_on_commit=False)() as db:
            node = await seed(db, "xray")
            await runtime.queue_locked(db, node, "blazecore", "switch", 12, {})
            await db.execute(update(runtime.commands).values(status="configuring"))
            for state in ("pending", "running"):
                await db.execute(update(runtime.xray).values(runtime_status=state))
                await db.commit()
                assert await enqueue_managed_subscription_changes(db) == 0
                assert await db.scalar(select(deferred.c.node_uuid)) == node
                assert await status(db, node, "xray") == (state, 7)
            manual = SqlManualSync(db)
            request = ManualSyncRequest(7, None, True)
            with pytest.raises(ManualSyncConflict, match="not ready"):
                await queue_manual_sync(manual, node, request, datetime.now(UTC))
            await db.execute(update(runtime.commands).values(status="ok"))
            await db.commit()
            await queue_manual_sync(manual, node, request, datetime.now(UTC))
            assert await status(db, node, "xray") == ("pending", 8)
    finally:
        await database.dispose()


@pytest.mark.asyncio
@pytest.mark.parametrize(("action", "prior", "after"), [("enable", "disabled", "running"), ("disable", "running", "disabled")])
async def test_uncertain_power_rechecks_same_attempt_without_restarting(tmp_path, monkeypatch, action, prior, after):
    database = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'uncertain.db'}")
    try:
        async with database.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(database, expire_on_commit=False)
        monkeypatch.setattr(control, "SessionLocal", sessions)
        async with sessions() as db:
            node = await seed(db, "blazecore")
            await db.execute(update(runtime.blaze).values(runtime_status=prior))
            await db.commit()
            queued = await runtime.enqueue(db, node, "blazecore", action, 7)
            session = AgentBinarySession(node, "fixture")
            session._session_capabilities = CAPABILITIES
            await session._push_core_commands(db)
            assert session.outgoing.get_nowait().operation == action
            reply = new_message("core_command_result", node, core_id="blazecore/default", generation=7,
                                operation=action, status="unconfirmed", payload={"operation_id": queued["operation_id"]})
            await session._core_command_result(reply)
            await session._push_core_commands(db)
            assert session.outgoing.empty()
            assert (await runtime.lookup(db, node, action, queued["operation_id"]))["status"] == "sent"
            assert await status(db, node, "blazecore") == (prior, 7)
            session._observe_power_at = 0
            await session._push_core_commands(db)
            observed = session.outgoing.get_nowait()
            assert observed.operation == "observe_" + action
            assert MessageToDict(observed.payload)["operation_id"] == queued["operation_id"]
            await db.rollback()
            reply.status = "ok"
            await session._core_command_result(reply)
            assert await status(db, node, "blazecore") == (after, 7)
    finally:
        await database.dispose()
