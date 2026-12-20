"""Race fixtures for Xray generation fences, only on disposable databases."""

import asyncio
import hashlib
from datetime import UTC, datetime
from uuid import uuid4

import pytest
from sqlalchemy import insert, select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.db.base import Base
from app.db.models import (
    node_agent_events,
    node_agent_registrations,
    node_agent_xray_desired,
    node_agent_xray_managed_inbounds,
)
from app.db.xray_desired import compare_write
from app.node_binary_transport import adapters as control
from app.node_core_results.adapters import SQLResultStore
from app.node_core_results.domain import Applied, CoreResult
from app.routers.node_xray_http import sql_agent_exchange, sql_profile_guard
from app.routers.node_xray_resources import queue_xray_refresh
from app.routers.node_xray_resources_http import sql_xray_documents
from app.xray_control.adapters import SQLControlState
from app.xray_control.application import XrayControl
from app.xray_control.domain import AgentReport, Change, Queued
from app.xray_resources.adapters import SQLResources
from app.xray_resources.application import XrayResources
from app.xray_resources.domain import Conflict

CONFIG = {"inbounds": [], "outbounds": []}


async def _seed(engine, *, configured=True):
    node = str(uuid4())
    secret = f"wl_node_{node}_synthetic_generation_fixture"
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
        await conn.execute(insert(node_agent_registrations).values(
            node_uuid=node, secret_hash=hashlib.sha256(secret.encode()).hexdigest(),
            display_name="fixture", status="approved", agent_version="test",
            capabilities=[], created_at=datetime.now(UTC),
        ))
        if configured:
            await conn.execute(insert(node_agent_xray_desired).values(
                node_uuid=node, generation=1, action="deploy", image_version="fixture",
                config=CONFIG, runtime_status="running", applied_generation=1, updated_at=datetime.now(UTC),
            ))
    return async_sessionmaker(engine, expire_on_commit=False), node, secret


async def _state(db, node):
    return (await db.execute(select(node_agent_xray_desired).where(
        node_agent_xray_desired.c.node_uuid == node,
    ))).mappings().one()


async def _stop(sessions, node):
    async with sessions() as db:
        state = SQLControlState(db)
        service = XrayControl(state, sql_profile_guard(db, lambda *_: "unused"), "fixture")
        return await service.change(Change(node, "stop", None, None, None))


@pytest.mark.asyncio
async def test_sql_background_refresh_preserves_explicit_pending_actions_and_only_bumps_current(tmp_path):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'generation-refresh.db'}")
    try:
        sessions, node, _ = await _seed(engine)
        for action in ("stop", "deploy", "update", "restart"):
            async with sessions() as db:
                assert await compare_write(db, node, 1, {
                    "action": action, "runtime_status": "pending",
                })
                await db.commit()
            async with sessions() as db:
                assert not await queue_xray_refresh(db, node, expected_generation=1)
                row = await _state(db, node)
                assert (row["generation"], row["action"], row["config"]) == (1, action, CONFIG)
        async with sessions() as db:
            assert await compare_write(db, node, 1, {"action": "reconfigure", "runtime_status": "running"})
            assert not await queue_xray_refresh(db, node, expected_generation=0)
            assert await queue_xray_refresh(db, node, expected_generation=1)
            await db.commit()
        async with sessions() as db:
            row = await _state(db, node)
            assert (row["generation"], row["action"], row["runtime_status"], row["config"]) == (
                2, "reconfigure", "pending", CONFIG,
            )
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_a_late_same_generation_error_cannot_erase_applied_progress(tmp_path):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'generation-progress.db'}")
    try:
        sessions, node, _ = await _seed(engine)
        async with sessions() as db:
            report = CoreResult(node, "xray", control.CORE_ID, 1, "requires_restart", "")
            assert await SQLResultStore(db).write(report, Applied(0, None))
            await db.commit()
            assert (await _state(db, node))["applied_generation"] == 1
        async with sessions() as db:
            report = AgentReport(node, 1, "error", "synthetic")
            assert await sql_agent_exchange(db).record_and_commit(report, 0, "synthetic")
            assert (await _state(db, node))["applied_generation"] == 1
    finally:
        await engine.dispose()


@pytest.mark.postgres
@pytest.mark.asyncio
async def test_postgres_concurrent_first_desired_write_has_one_real_winner(postgres_engine):
    sessions, node, _ = await _seed(postgres_engine, configured=False)
    read = asyncio.Barrier(2)
    async def create(image):
        async with sessions() as db:
            adapter = SQLControlState(db)
            assert await adapter.current(node, row_lock=True) is None
            await read.wait()
            accepted = await adapter.write_and_commit(
                node, Queued(1, "deploy", image, CONFIG), expected_generation=None,
            )
            return image, accepted
    outcomes = await asyncio.wait_for(asyncio.gather(create("first"), create("second")), 10)
    assert sorted(result for _, result in outcomes) == [False, True]
    winner, = [image for image, ok in outcomes if ok]
    async with sessions() as db:
        row = await _state(db, node)
        assert (row["generation"], row["image_version"]) == (1, winner)


@pytest.mark.postgres
@pytest.mark.asyncio
async def test_postgres_losing_result_ack_is_stale_and_event_stays_absent(postgres_engine, monkeypatch):
    sessions, node, secret = await _seed(postgres_engine)
    observed = asyncio.Event()
    release = asyncio.Event()

    class ResultAfterRead(SQLResultStore):
        async def current(self, result):
            current = await super().current(result)
            if result.generation == 1:
                observed.set()
                await release.wait()
            return current

    monkeypatch.setattr(control, "SessionLocal", sessions)
    monkeypatch.setattr(control, "SQLResultStore", ResultAfterRead)
    session = control.AgentBinarySession(node, secret)
    await session.receive(control.new_message("hello", node))
    assert session.outgoing.get_nowait().kind == "hello_ack"
    old = control.new_message("result", node, core_id=control.CORE_ID, generation=1, status="running")
    reader = asyncio.create_task(session.receive(old))
    try:
        await asyncio.wait_for(observed.wait(), 8)
        assert (await asyncio.wait_for(_stop(sessions, node), 8))["generation"] == 2
    finally:
        release.set()
        await asyncio.wait_for(reader, 8)
    response = session.outgoing.get_nowait()
    assert (response.kind, response.generation, response.status) == ("ack", 1, "stale")
    async with sessions() as db:
        row = await _state(db, node)
        assert (row["generation"], row["action"], row["runtime_status"]) == (2, "stop", "pending")
        assert (await db.execute(select(node_agent_events.c.event_uuid))).all() == []
    await session.receive(control.new_message("result", node, core_id=control.CORE_ID, generation=2, status="stopped"))
    response = session.outgoing.get_nowait()
    assert (response.kind, response.generation, response.status) == ("ack", 2, "accepted")
    async with sessions() as db:
        events = (await db.execute(select(node_agent_events.c.generation, node_agent_events.c.kind))).all()
        assert events == [(2, "xray_result")]


@pytest.mark.postgres
@pytest.mark.asyncio
@pytest.mark.parametrize(("status", "error"), [("disabled", None), ("error", "switch_timeout")])
async def test_postgres_xray_receipt_cannot_overwrite_same_generation_transition(postgres_engine, status, error):
    sessions, node, _ = await _seed(postgres_engine)
    report = CoreResult(node, "xray", control.CORE_ID, 1, "running", "")
    async with sessions() as reader:
        store = SQLResultStore(reader)
        await store.lock()
        assert (await store.current(report)).runtime_status == "running"
        async with sessions() as writer:
            async with asyncio.timeout(8):
                assert await compare_write(writer, node, 1, {"runtime_status": status, "last_error": error})
                await writer.commit()
        assert not await store.write(report, Applied(1, None))
        await store.rollback()
        row = await _state(reader, node)
        assert (row["runtime_status"], row["last_error"]) == (status, error)


@pytest.mark.postgres
@pytest.mark.asyncio
async def test_postgres_lost_resource_refresh_rolls_back_its_binding_write(postgres_engine):
    sessions, node, _ = await _seed(postgres_engine)
    staged = asyncio.Event()
    release = asyncio.Event()
    async with sessions() as db:
        await db.execute(insert(node_agent_xray_managed_inbounds).values(
            node_uuid=node, inbound_tag="fixture-tag", created_at=datetime.now(UTC),
        ))
        await db.commit()

    class ResourceAfterBinding(SQLResources):
        async def remove_inbound(self, node, tag):
            removed = await super().remove_inbound(node, tag)
            assert removed is True
            staged.set()
            await release.wait()
            return removed

    async def disable():
        async with sessions() as db:
            service = XrayResources(ResourceAfterBinding(db), sql_xray_documents(db), 12, frozenset({"vless"}))
            with pytest.raises(Conflict, match="stale"):
                await service.disable(node, "fixture-tag", 1)

    refresh = asyncio.create_task(disable())
    try:
        await asyncio.wait_for(staged.wait(), 8)
        assert (await asyncio.wait_for(_stop(sessions, node), 8))["generation"] == 2
    finally:
        release.set()
        await asyncio.wait_for(refresh, 8)
    async with sessions() as db:
        assert await db.scalar(select(node_agent_xray_managed_inbounds.c.inbound_tag)) == "fixture-tag"
        row = await _state(db, node)
        assert (row["generation"], row["action"], row["runtime_status"]) == (2, "stop", "pending")
