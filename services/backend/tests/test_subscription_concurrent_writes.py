"""Offline two-session tests of status authority and device first-write ownership."""

import asyncio
from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock
from uuid import uuid4

import pytest
import pytest_asyncio
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.db import Base
from app.db.crud.hwid import get_subscription_hwid_by_value, register_subscription_hwid
from app.db.crud.subscription import get_subscriptions_for_status_update
from app.db.models import Subscription, SubscriptionHWID, SubscriptionStatus
from app.db.subscription_events import subscription_device_events
from app.device_webhook_delivery.adapters import runtime as device_webhook
from app.operator_context.adapters import OperatorType
from app.subscription.adapters.bulk_status import SqlAccountStatus
from app.subscription.adapters.management import SubscriptionManagementOperation
from app.subscription.adapters.public_batch import SqlPublicBatch
from app.subscription.application.bulk_status import toggle_accounts
from app.subscription.domain.status_changes import CorePolicyRequired
from tests.support.owner_webhooks import webhook_owner


@pytest_asyncio.fixture
async def registry(tmp_path):
    engine = create_async_engine(
        f"sqlite+aiosqlite:///{(tmp_path / 'registry.db').as_posix()}", connect_args={"timeout": 5}
    )
    sessions = async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
    uuid = uuid4()
    async with engine.begin() as conn:
        await conn.exec_driver_sql("PRAGMA journal_mode=WAL")
        await conn.run_sync(Base.metadata.create_all)
    async with sessions() as db:
        db.add(Subscription(uuid=uuid))
        await db.commit()
    try:
        yield sessions, uuid
    finally:
        await engine.dispose()


async def _bulk_status_reads_core_authority(registry):
    sessions, uuid = registry
    reader_entered = asyncio.Event()
    operation = SubscriptionManagementOperation(OperatorType.API)
    admin = SimpleNamespace(is_owner=True, username="fixture-owner", role=None)
    project = AsyncMock(side_effect=AssertionError("a denied change must not project"))

    async def visible(*args, **kwargs):
        reader_entered.set()
        return await operation._get_validated_subscriptions_by_uuids(*args, **kwargs)

    async with sessions() as writer, sessions() as contender:
        # Keep a stale application object on the second session across the lock.
        already_read = await contender.get(Subscription, uuid)
        assert not already_read.entitlement_revision
        first = await operation._get_validated_subscriptions_by_uuids(
            writer, [uuid], admin, scope_action="update", lock_status=True,
        )
        first[0].entitlement_revision = 1
        await writer.flush()
        adapter = SqlAccountStatus(
            contender, admin, select_visible=visible, reload=operation._load_subscriptions_by_uuids, project=project,
        )

        second = asyncio.create_task(toggle_accounts(
            adapter, [uuid], disabled=True, core_policy=False, clock=lambda: datetime.now(UTC),
        ))
        await asyncio.wait_for(reader_entered.wait(), 5)
        await asyncio.wait({second}, timeout=0.05)
        await writer.commit()
        with pytest.raises(CorePolicyRequired):
            await asyncio.wait_for(second, 5)
        project.assert_not_awaited()

    async with sessions() as db:
        row = await db.get(Subscription, uuid)
        assert row.entitlement_revision == 1
        assert row.status is SubscriptionStatus.active


async def _duplicate_hwid_registrations(registry, monkeypatch):
    sessions, uuid = registry
    first_added = asyncio.Event()
    finish_first = asyncio.Event()
    second_observed = asyncio.Event()
    enqueue = device_webhook.enqueue_device_event
    async with sessions() as db:
        admin_id = await webhook_owner(db, monkeypatch)
        row = await db.get(Subscription, uuid)
        row.admin_id = admin_id
        await db.commit()
    dispatch = Mock()
    monkeypatch.setattr(device_webhook, "dispatch_after_commit", dispatch)

    async def queue(db, kind, *args):
        event_id = await enqueue(db, kind, *args)
        if not first_added.is_set():
            first_added.set()
            await finish_first.wait()
        return event_id

    monkeypatch.setattr(device_webhook, "enqueue_device_event", queue)

    async def register(*, verify_initial_read=False):
        async with sessions() as db:
            if verify_initial_read:
                assert await get_subscription_hwid_by_value(db, uuid, "fixture-device") is None
                second_observed.set()
            return await register_subscription_hwid(db, uuid, "fixture-device", device_os="fixture", limit=None)

    first = asyncio.create_task(register())
    try:
        await asyncio.wait_for(first_added.wait(), 5)
        second = asyncio.create_task(register(verify_initial_read=True))
        await asyncio.wait_for(second_observed.wait(), 5)
        await asyncio.wait({second}, timeout=0.05)
    finally:
        finish_first.set()
    assert await asyncio.wait_for(first, 5)
    assert await asyncio.wait_for(second, 5)

    async with sessions() as db:
        kinds = (await db.scalars(select(subscription_device_events.c.event_type))).all()
        devices = (await db.scalars(select(SubscriptionHWID.id))).all()
    assert len(devices) == 1
    assert kinds == ["device.added"]
    dispatch.assert_called_once()

@pytest.mark.asyncio
async def test_bulk_status_reads_core_authority_after_waiting_for_other_writer(registry):
    await _bulk_status_reads_core_authority(registry)


@pytest.mark.asyncio
async def test_two_unlimited_first_observations_persist_and_dispatch_one_added_event(registry, monkeypatch):
    await _duplicate_hwid_registrations(registry, monkeypatch)


@pytest_asyncio.fixture
async def postgres_registry(postgres_engine, postgres_sessions):
    async with postgres_engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    uuid = uuid4()
    async with postgres_sessions() as db:
        db.add(Subscription(uuid=uuid))
        await db.commit()
    return postgres_sessions, uuid


@pytest.mark.postgres
@pytest.mark.asyncio
async def test_postgres_bulk_status_reads_current_locked_row(postgres_registry):
    await _bulk_status_reads_core_authority(postgres_registry)


@pytest.mark.postgres
@pytest.mark.asyncio
async def test_postgres_duplicate_unlimited_hwid_dispatches_once(postgres_registry, monkeypatch):
    await _duplicate_hwid_registrations(postgres_registry, monkeypatch)


@pytest.mark.asyncio
async def test_public_bulk_preflight_and_status_write_use_the_same_sqlite_transaction(registry):
    sessions, uuid = registry
    async with sessions() as db:
        adapter = SqlPublicBatch(
            db, SimpleNamespace(id=None), scoped=lambda *args, **kwargs: select(Subscription),
            require_core=AsyncMock(),
        )
        facts = await adapter.visible({uuid}, "update")
        assert [fact.uuid for fact in facts] == [uuid]
        transaction = db.sync_session.get_transaction()
        rows = await get_subscriptions_for_status_update(db, [uuid], admin_id=None)
        assert [row.uuid for row in rows] == [uuid]
        assert transaction is not None and db.sync_session.get_transaction() is transaction
