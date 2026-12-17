"""Bounded public reset batch transaction and admission checks on disposable databases."""

import asyncio
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
import pytest_asyncio
from fastapi import HTTPException
from sqlalchemy import func, insert, select, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.db import Base
from app.db.crud import subscription as crud
from app.db.crud.settings import write_traffic_accounting
from app.db.models import (
    Admin,
    AdminRole,
    Group,
    ProxyInbound,
    Settings,
    Subscription,
    SubscriptionStatus,
    SubscriptionUsageResetLogs,
    inbounds_groups_association,
    node_agent_registrations,
    node_agent_xray_desired,
    node_agent_xray_managed_inbounds,
    subscriptions_groups_association,
)
from app.db.subscription_reconcile import subscription_reconcile_state
from app.models.settings import TrafficAccountingSettings
from app.node_traffic_reporting import XrayTrafficSample, XrayTrafficSnapshot, record_xray_traffic
from app.operation.subscription_management import SubscriptionManagementOperation
from app.routers import subscriptions
from app.subscription.adapters import selected_accounts
from app.subscription.application.public_batch import SubscriptionBatchAction


@pytest_asyncio.fixture
async def sessions(tmp_path):
    engine = create_async_engine(f"sqlite+aiosqlite:///{(tmp_path / 'bulk-reset.db').as_posix()}")
    try:
        async with engine.begin() as conn:
            await conn.exec_driver_sql("PRAGMA journal_mode=WAL")
            await conn.run_sync(Base.metadata.create_all)
        yield async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
    finally:
        await engine.dispose()


async def _seed(sessions):
    node = str(uuid4())
    billing, limited, hidden = uuid4(), uuid4(), uuid4()
    now = datetime.now(UTC)
    async with sessions() as db:
        role = AdminRole(name="fixture")
        inbound, group = ProxyInbound(tag="fixture"), Group(name="fixture", inbounds=[])
        db.add_all([role, inbound, group, Settings(webhook={}, notification_enable={}, subscription={}, hwid={}, general={})])
        await db.flush()
        owners = [
            Admin(username=name, hashed_password="fixture-only", role_id=role.id)
            for name in ("fixture-owner", "fixture-peer")
        ]
        db.add_all(owners)
        await db.flush()
        owner_id, peer_id = (row.id for row in owners)
        db.add_all([
            Subscription(uuid=billing, entitlement="active", used_traffic=95, data_limit=100,
                         status=SubscriptionStatus.active, admin_id=owner_id),
            Subscription(uuid=limited, entitlement="active", used_traffic=100, data_limit=100,
                         status=SubscriptionStatus.limited, admin_id=owner_id),
            Subscription(uuid=hidden, entitlement="suspended", used_traffic=100, data_limit=100,
                         status=SubscriptionStatus.limited, admin_id=owner_id),
        ])
        await db.flush()
        await db.execute(insert(inbounds_groups_association).values(inbound_id=inbound.id, group_id=group.id))
        await db.execute(insert(subscriptions_groups_association), [
            {"subscription_uuid": product, "groups_id": group.id} for product in (billing, limited, hidden)
        ])
        await db.execute(node_agent_registrations.insert().values(
            node_uuid=node, secret_hash="fixture-only", display_name="fixture", status="approved",
            agent_version="fixture", capabilities={}, created_at=now,
        ))
        await db.execute(node_agent_xray_desired.insert().values(
            node_uuid=node, generation=1, applied_generation=1, action="reconfigure",
            image_version="fixture", runtime_status="running", updated_at=now,
        ))
        await db.execute(node_agent_xray_managed_inbounds.insert().values(
            node_uuid=node, inbound_tag=inbound.tag, created_at=now,
        ))
        await db.commit()
        await write_traffic_accounting(db, TrafficAccountingSettings(enabled=True))
    return node, billing, limited, hidden, owner_id, peer_id


def _isolate_projections(monkeypatch):
    async def project(_op, row):
        return SimpleNamespace(uuid=row.uuid, status=row.status)

    monkeypatch.setattr(SubscriptionManagementOperation, "validate_subscription", project)
    monkeypatch.setattr(selected_accounts, "nudge_subscription_reconcile", AsyncMock())
    monkeypatch.setattr(selected_accounts.notification, "reset_subscription_data_usage", AsyncMock())
    monkeypatch.setattr(selected_accounts.notification, "subscription_status_change", AsyncMock())


async def _reset(sessions, admin, *subjects):
    async with sessions() as db:
        return await subscriptions.perform_subscription_batch_action(
            SubscriptionBatchAction.reset_usage, subscriptions.SubscriptionBatchRequest(uuids=set(subjects)), db, admin,
        )


async def _assert_billing_and_selected_reset_are_ordered(sessions, monkeypatch):
    node, billing, limited, hidden, owner, _ = await _seed(sessions)
    admin = SimpleNamespace(is_owner=True, id=owner, username="fixture-owner", is_limited=False)
    _isolate_projections(monkeypatch)
    epoch = datetime.now(UTC) - timedelta(minutes=5)
    inside_reset, release_reset, billing_started = asyncio.Event(), asyncio.Event(), asyncio.Event()
    real_reset = crud._reset_subscriptions_traffic_and_log

    async def gated_reset(*args, **kwargs):
        inside_reset.set()
        await release_reset.wait()
        return await real_reset(*args, **kwargs)

    def report(count):
        return XrayTrafficSnapshot(
            epoch=epoch, samples=[XrayTrafficSample(subscription_uuid=billing, uplink=count, downlink=0)],
        )

    async def sample_once():
        async with sessions() as db:
            billing_started.set()
            return await record_xray_traffic(db, node, report(20))

    async with sessions() as db:
        assert (await record_xray_traffic(db, node, report(10)))["billed_bytes"] == 0
    with monkeypatch.context() as paused:
        paused.setattr(crud, "_reset_subscriptions_traffic_and_log", gated_reset)
        reset = asyncio.create_task(_reset(sessions, admin, limited, billing, hidden))
        try:
            await asyncio.wait_for(inside_reset.wait(), 8)
            charge = asyncio.create_task(sample_once())
            await asyncio.wait_for(billing_started.wait(), 8)
        finally:
            release_reset.set()
        result, usage = await asyncio.wait_for(asyncio.gather(reset, charge), 12)

    assert result.uuids == sorted((billing, limited, hidden), key=str)
    assert usage["billed_bytes"] == 10
    async with sessions() as db:
        replay = await record_xray_traffic(db, node, report(20))
        assert replay["billed_bytes"] == 0
        assert (await db.get(Subscription, billing)).used_traffic == 10
        assert (await db.get(Subscription, hidden)).entitlement == "suspended"
        history = (await db.execute(select(
            SubscriptionUsageResetLogs.subscription_uuid, SubscriptionUsageResetLogs.used_traffic_at_reset,
        ))).all()
        assert dict(history) == {billing: 95, limited: 100, hidden: 100}
        assert await db.scalar(select(subscription_reconcile_state.c.requested_revision)) == 1

    assert (await _reset(sessions, admin, limited, billing, hidden)).count == 3
    async with sessions() as db:
        assert await db.scalar(select(subscription_reconcile_state.c.requested_revision)) == 1
        assert (await db.get(Subscription, billing)).used_traffic == 0


async def _assert_scope_transfer_and_affect_failure_are_atomic(sessions, monkeypatch):
    _, billing, limited, hidden, owner, peer = await _seed(sessions)
    _isolate_projections(monkeypatch)
    role = SimpleNamespace(
        permissions={"subscriptions": {"reset_usage": {"scope": 1}}}, disabled_when_limited=False,
    )
    admin = SimpleNamespace(is_owner=False, id=owner, username="fixture-owner", is_limited=False, role=role)
    entered = asyncio.Event()

    async def caller():
        entered.set()
        return await _reset(sessions, admin, billing, limited)

    async with sessions() as concurrent:
        await concurrent.execute(update(Subscription).where(Subscription.uuid == limited).values(admin_id=peer))
        next_call = asyncio.create_task(caller())
        try:
            await asyncio.wait_for(entered.wait(), 8)
        finally:
            await concurrent.commit()
    with pytest.raises(HTTPException) as denied:
        await asyncio.wait_for(next_call, 12)
    assert denied.value.status_code == 404

    full = SimpleNamespace(is_owner=True, id=owner, username="fixture-owner", is_limited=False)
    with monkeypatch.context() as failed:
        failed.setattr(crud, "mark_reconcile_intent", AsyncMock(side_effect=RuntimeError("fixture storage failure")))
        with pytest.raises(RuntimeError, match="fixture storage failure"):
            await _reset(sessions, full, hidden, limited, billing)

    async with sessions() as db:
        current = (await db.execute(select(Subscription.uuid, Subscription.used_traffic))).all()
        assert dict(current) == {billing: 95, limited: 100, hidden: 100}
        assert await db.scalar(select(func.count()).select_from(SubscriptionUsageResetLogs)) == 0
        assert await db.scalar(select(subscription_reconcile_state.c.requested_revision)) is None
    selected_accounts.nudge_subscription_reconcile.assert_not_awaited()


@pytest.mark.asyncio
async def test_sqlite_bulk_reset_and_billing_preserve_bytes(sessions, monkeypatch):
    await _assert_billing_and_selected_reset_are_ordered(sessions, monkeypatch)


@pytest.mark.asyncio
async def test_sqlite_bulk_reset_revalidates_scoped_selection(sessions, monkeypatch):
    await _assert_scope_transfer_and_affect_failure_are_atomic(sessions, monkeypatch)


@pytest.mark.postgres
@pytest.mark.asyncio
async def test_postgres_bulk_reset_and_billing_preserve_bytes(postgres_engine, postgres_sessions, monkeypatch):
    async with postgres_engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    await _assert_billing_and_selected_reset_are_ordered(postgres_sessions, monkeypatch)


@pytest.mark.postgres
@pytest.mark.asyncio
async def test_postgres_bulk_reset_revalidates_scoped_selection(postgres_engine, postgres_sessions, monkeypatch):
    async with postgres_engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    await _assert_scope_transfer_and_affect_failure_are_atomic(postgres_sessions, monkeypatch)
