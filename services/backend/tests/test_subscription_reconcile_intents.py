"""Offline durable intent atomicity, pagination and restart acceptance."""

import asyncio
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
import pytest_asyncio
from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.db import Base
from app.db.crud.subscription import bulk_revoke_subscription_sub, remove_subscriptions
from app.db.models import (
    Subscription,
    node_agent_registrations,
    node_agent_xray_desired as desired,
    node_agent_xray_managed_inbounds,
)
from app.db.subscription_reconcile import (
    commit_with_reconcile_intent,
    mark_reconcile_intent,
    subscription_reconcile_deferred as deferred,
    subscription_reconcile_state as state,
)
from app.node_subscription_sync.adapters import stage_subscription_refresh
from app.subscription.adapters import delivery_runtime as subscription_delivery
from app.subscription.adapters.reconcile_intents import (
    SqlReconcileIntents,
    backoff_failed_page,
)
from app.subscription.application.reconcile_intents import process_deferred_intents, process_reconcile_intents
from app.subscription.domain.reconcile_intents import ReconcilePageConflict

NOW = datetime(2030, 1, 1, tzinfo=UTC)


@pytest_asyncio.fixture
async def sessions(tmp_path):
    url = f"sqlite+aiosqlite:///{(tmp_path / 'intent.db').as_posix()}"
    engine = create_async_engine(url, connect_args={"timeout": 5})
    async with engine.begin() as conn:
        await conn.exec_driver_sql("PRAGMA journal_mode=WAL")
        await conn.run_sync(Base.metadata.create_all)
    try:
        yield async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
    finally:
        await engine.dispose()


async def _seed(session_factory, count=2):
    nodes = [str(UUID(int=n)) for n in range(1, count + 1)]
    async with session_factory() as db:
        await db.execute(node_agent_registrations.insert(), [
            {"node_uuid": node, "secret_hash": "fixture-only", "display_name": "fixture", "status": "approved",
             "agent_version": "fixture", "capabilities": {}, "created_at": NOW} for node in nodes
        ])
        await db.execute(desired.insert(), [
            {"node_uuid": node, "generation": 10, "applied_generation": 10, "action": "reconfigure",
             "image_version": "fixture", "runtime_status": "running", "updated_at": NOW} for node in nodes
        ])
        await db.execute(node_agent_xray_managed_inbounds.insert(), [
            {"node_uuid": node, "inbound_tag": "fixture", "created_at": NOW} for node in nodes
        ])
        await db.commit()
    return nodes


async def _mark(session_factory):
    async with session_factory() as db:
        await mark_reconcile_intent(db)
        await db.commit()


async def _run(session_factory, now=NOW, **options):
    async with session_factory() as db:
        return await process_reconcile_intents(SqlReconcileIntents(db), now, **options)


async def _retry(session_factory, now=NOW):
    async with session_factory() as db:
        return await process_deferred_intents(SqlReconcileIntents(db), now)


async def _generations(session_factory):
    async with session_factory() as db:
        return {key: value for key, value in (await db.execute(select(desired.c.node_uuid, desired.c.generation))).all()}


@pytest.mark.asyncio
async def test_commit_and_rollback_couple_business_state_to_intent_without_sending(sessions):
    await _seed(sessions)
    uuid = uuid4()
    async with sessions() as db:
        db.add(Subscription(uuid=uuid))
        await db.flush()
        await mark_reconcile_intent(db)
        await db.rollback()
    async with sessions() as db:
        assert await db.get(Subscription, uuid) is None
        assert await db.scalar(select(state.c.requested_revision)) is None
        db.add(Subscription(uuid=uuid))
        await commit_with_reconcile_intent(db)
    async with sessions() as db:
        assert await db.get(Subscription, uuid) is not None
        assert await db.scalar(select(state.c.requested_revision)) == 1
    assert set((await _generations(sessions)).values()) == {10}
    assert await _run(sessions) == 2
    assert await _run(sessions) == 0


@pytest.mark.asyncio
async def test_more_than_256_nodes_progress_from_cursor_and_a_mid_pass_request_is_not_lost(sessions):
    nodes = await _seed(sessions, 270)
    await _mark(sessions)
    assert await _run(sessions) == 64
    await _mark(sessions)
    counts = [await _run(sessions) for _ in range(4)]
    assert counts == [64, 64, 64, 14]
    generations = await _generations(sessions)
    assert [generations[node] for node in nodes] == [11] * 270
    assert [await _run(sessions) for _ in range(5)] == [64, 64, 64, 64, 14]
    assert set((await _generations(sessions)).values()) == {12}
    assert await _run(sessions) == 0


@pytest.mark.asyncio
async def test_deferred_explicit_rollout_does_not_hold_cursor_and_gone_target_is_retired(sessions):
    nodes = await _seed(sessions, 4)
    async with sessions() as db:
        await db.execute(
            update(desired).where(desired.c.node_uuid.in_(nodes[:2])).values(action="update", runtime_status="pending")
        )
        await db.execute(update(desired).where(desired.c.node_uuid == nodes[3]).values(action="stop"))
        await db.commit()
    await _mark(sessions)
    assert await _run(sessions, page_size=1) == 0
    assert await _run(sessions, page_size=1) == 0
    assert await _run(sessions, page_size=1) == 1
    assert await _retry(sessions, NOW + timedelta(seconds=5)) == 0
    async with sessions() as db:
        due = (await db.execute(select(deferred.c.node_uuid, deferred.c.attempts).order_by(deferred.c.node_uuid))).all()
        assert due == [(nodes[0], 1), (nodes[1], 1)]
        await db.execute(update(desired).where(desired.c.node_uuid == nodes[0]).values(runtime_status="running"))
        await db.execute(delete(node_agent_xray_managed_inbounds).where(
            node_agent_xray_managed_inbounds.c.node_uuid == nodes[1]
        ))
        await db.commit()
    assert await _retry(sessions, NOW + timedelta(seconds=11)) == 1
    assert await _retry(sessions, NOW + timedelta(seconds=11)) == 0
    async with sessions() as db:
        assert (await db.scalars(select(deferred.c.node_uuid))).all() == []
    assert await _generations(sessions) == dict(zip(nodes, [11, 10, 11, 10], strict=True))


async def _failed_page_rolls_back_and_recovers(sessions, monkeypatch):
    nodes = await _seed(sessions)
    await _mark(sessions)
    original = SqlReconcileIntents.queue
    failed_claims = []

    async def fail_second(self, target):
        if target.node_uuid == nodes[1]:
            failed_claims.append(self.claimed)
            return False
        return await original(self, target)

    monkeypatch.setattr(SqlReconcileIntents, "queue", fail_second)
    monkeypatch.setattr(subscription_delivery, "GetDB", sessions)
    with pytest.raises(ReconcilePageConflict):
        await subscription_delivery.sync_subscription_access(None)
    assert await _generations(sessions) == dict.fromkeys(nodes, 10)
    async with sessions() as db:
        row = (await db.execute(select(state))).mappings().one()
        assert (row["completed_revision"], row["after_node_uuid"], row["failures"]) == (0, None, 1)
    monkeypatch.setattr(SqlReconcileIntents, "queue", original)
    assert await _run(sessions, datetime.now(UTC) + timedelta(days=1)) == 2
    async with sessions() as db:
        await backoff_failed_page(db, failed_claims[0], NOW)
        row = (await db.execute(select(state))).mappings().one()
        assert (row["completed_revision"], row["failures"]) == (1, 0)
        assert not await stage_subscription_refresh(db, nodes[0], 10, "reconfigure")
    assert await _generations(sessions) == dict.fromkeys(nodes, 11)


@pytest.mark.asyncio
async def test_failed_page_rolls_back_generation_and_ack_then_recovers_with_new_session(sessions, monkeypatch):
    await _failed_page_rolls_back_and_recovers(sessions, monkeypatch)


@pytest.mark.postgres
@pytest.mark.asyncio
async def test_postgres_page_failure_and_restart(postgres_engine, postgres_sessions, monkeypatch):
    async with postgres_engine.begin() as db:
        await db.run_sync(Base.metadata.create_all)
    await _failed_page_rolls_back_and_recovers(postgres_sessions, monkeypatch)


@pytest.mark.postgres
@pytest.mark.asyncio
async def test_postgres_workers_do_not_double_ack_one_intent(postgres_engine, postgres_sessions):
    async with postgres_engine.begin() as db:
        await db.run_sync(Base.metadata.create_all)
    nodes = await _seed(postgres_sessions, 12)
    await asyncio.gather(_mark(postgres_sessions), _mark(postgres_sessions))
    holding = asyncio.Event()
    release = asyncio.Event()
    second_entered = asyncio.Event()

    class HeldWorker(SqlReconcileIntents):
        async def scan(self, cursor, limit):
            holding.set()
            await release.wait()
            return await super().scan(cursor, limit)

    class SecondWorker(SqlReconcileIntents):
        async def lock_sweep(self):
            second_entered.set()
            return await super().lock_sweep()

    async def run_with(adapter):
        async with postgres_sessions() as db:
            return await process_reconcile_intents(adapter(db), NOW)

    first = asyncio.create_task(run_with(HeldWorker))
    try:
        await asyncio.wait_for(holding.wait(), 5)
        second = asyncio.create_task(run_with(SecondWorker))
        await asyncio.wait_for(second_entered.wait(), 5)
        assert not second.done()
    finally:
        release.set()
    assert await asyncio.wait_for(first, 5) == 12
    assert await asyncio.wait_for(second, 5) == 0
    assert await _generations(postgres_sessions) == dict.fromkeys(nodes, 11)


@pytest.mark.asyncio
async def test_bulk_reissue_and_delete_each_mark_one_intent_and_noops_do_not(sessions):
    uuids = [uuid4(), uuid4()]
    async with sessions() as db:
        rows = [Subscription(uuid=uuid, proxy_settings={"fixture": "old"}) for uuid in uuids]
        for index, row in enumerate(rows):
            row.legacy_digest = f"synthetic-digest-{index}"
            row.legacy_ciphertext = "synthetic-only"
            row.legacy_expires_at = NOW
        db.add_all(rows)
        await db.commit()
        assert await bulk_revoke_subscription_sub(db, []) == []
        assert await db.scalar(select(state.c.requested_revision)) is None
        await bulk_revoke_subscription_sub(
            db, rows, proxy_settings_by_subscription_uuid={uuid: {"fixture": "new"} for uuid in uuids},
        )
        assert await db.scalar(select(state.c.requested_revision)) == 1
        assert all(row.access_generation == 2 and row.proxy_settings == {"fixture": "new"} for row in rows)
        assert all(row.legacy_digest is None and row.legacy_ciphertext is None for row in rows)
        await remove_subscriptions(db, rows)
        assert await db.scalar(select(state.c.requested_revision)) == 2
        await remove_subscriptions(db, [Subscription(uuid=uuid) for uuid in uuids])
        assert await db.scalar(select(state.c.requested_revision)) == 2
        assert not (await db.scalars(select(Subscription.uuid))).all()
