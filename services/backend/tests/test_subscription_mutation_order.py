"""Disposable storage controls for serialized subscription mutations."""

import asyncio
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
import pytest_asyncio
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.db import Base
from app.db.crud.subscription import (
    _SqlExpiryDeletionStore,
    get_active_to_expire_subscriptions,
    get_active_to_limited_subscriptions,
    update_subscriptions_status,
)
from app.db.models import Subscription, SubscriptionStatus
from app.db.subscription_reconcile import subscription_reconcile_state
from app.routers import subscriptions
from app.subscription.adapters import management, single_lifecycle
from app.subscription.adapters.management import SubscriptionManagementOperation


@pytest_asyncio.fixture
async def sessions(tmp_path):
    engine = create_async_engine(f"sqlite+aiosqlite:///{(tmp_path / 'mutations.db').as_posix()}")
    try:
        async with engine.begin() as conn:
            await conn.exec_driver_sql("PRAGMA journal_mode=WAL")
            await conn.run_sync(Base.metadata.create_all)
        yield async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
    finally:
        await engine.dispose()


async def _reissue_preserves_each_committed_generation(sessions, monkeypatch):
    subject = uuid4()
    async with sessions() as db:
        db.add(Subscription(uuid=subject))
        await db.commit()
    monkeypatch.setattr(single_lifecycle, "nudge_subscription_reconcile", AsyncMock())
    monkeypatch.setattr(single_lifecycle.notification, "subscription_access_revoked", AsyncMock())

    async def signature_view(_operation, row):
        # Record the operation's generation rather than reading or emitting any real bearer data.
        return SimpleNamespace(uuid=row.uuid, subscription_url=f"https://fixture.invalid/{row.access_generation}")

    settings = SimpleNamespace(url_prefix="https://fixture.invalid")
    monkeypatch.setattr(management, "subscription_settings", AsyncMock(return_value=settings))
    monkeypatch.setattr(SubscriptionManagementOperation, "validate_subscription", signature_view)
    admin = SimpleNamespace(is_owner=True, username="fixture-admin")

    async def rotate():
        async with sessions() as db:
            return await subscriptions.reissue_subscription(subject, db, admin)

    first, second = await asyncio.wait_for(asyncio.gather(rotate(), rotate()), 12)
    assert {first.url, second.url} == {"https://fixture.invalid/2", "https://fixture.invalid/3"}
    async with sessions() as db:
        assert (await db.get(Subscription, subject)).access_generation == 3
        assert await db.scalar(select(subscription_reconcile_state.c.requested_revision)) == 2


async def _scheduler_revalidates_current_mutation_facts(sessions):
    now = datetime.now(UTC)
    grace_past = now - timedelta(days=2)
    renewed, expired, reset, limited, renewed_cleanup, due_cleanup = [uuid4() for _ in range(6)]
    async with sessions() as db:
        for subject in (renewed, expired):
            user = Subscription(uuid=subject, status=SubscriptionStatus.active)
            user.expire = grace_past
            db.add(user)
        for subject in (reset, limited):
            db.add(Subscription(uuid=subject, status=SubscriptionStatus.active, used_traffic=50, data_limit=50))
        for subject in (renewed_cleanup, due_cleanup):
            db.add(Subscription(uuid=subject, status=SubscriptionStatus.expired,
                                auto_delete_in_days=0, last_status_change=grace_past))
        await db.commit()

    async with sessions() as stale_expiry, sessions() as stale_quota, sessions() as stale_cleanup:
        to_expire = await get_active_to_expire_subscriptions(stale_expiry)
        to_limit = await get_active_to_limited_subscriptions(stale_quota)
        cleanup = _SqlExpiryDeletionStore(stale_cleanup)
        candidates = await cleanup.candidates(False)
        initially_due = [candidate.subscription_uuid for candidate in candidates]
        assert set(initially_due) == {renewed_cleanup, due_cleanup}

        async with sessions() as owner:
            await owner.execute(update(Subscription).where(Subscription.uuid.in_((renewed, renewed_cleanup)))
                                .values(status=SubscriptionStatus.active, _expire=now + timedelta(days=30)))
            await owner.execute(update(Subscription).where(Subscription.uuid == reset).values(used_traffic=0))
            await owner.commit()

        assert [row.uuid for row in await update_subscriptions_status(
            stale_expiry, to_expire, SubscriptionStatus.expired,
        )] == [expired]
        assert [row.uuid for row in await update_subscriptions_status(
            stale_quota, to_limit, SubscriptionStatus.limited,
        )] == [limited]
        assert [receipt.uuid for receipt in await cleanup.snapshot(initially_due)] == [due_cleanup]
        await cleanup.commit_deletion(initially_due)

    async with sessions() as db:
        live = {row.uuid: row.status for row in (await db.scalars(select(Subscription))).all()}
        assert live == {
            renewed: SubscriptionStatus.active,
            renewed_cleanup: SubscriptionStatus.active,
            reset: SubscriptionStatus.active,
            expired: SubscriptionStatus.expired,
            limited: SubscriptionStatus.limited,
        }
        assert await db.scalar(select(subscription_reconcile_state.c.requested_revision)) == 3


@pytest.mark.asyncio
async def test_sqlite_reissue_orders_generations(sessions, monkeypatch):
    await _reissue_preserves_each_committed_generation(sessions, monkeypatch)


@pytest.mark.asyncio
async def test_sqlite_scheduler_revalidates_renewal_and_quota(sessions):
    await _scheduler_revalidates_current_mutation_facts(sessions)


@pytest.mark.postgres
@pytest.mark.asyncio
async def test_postgres_reissue_orders_generations(postgres_engine, postgres_sessions, monkeypatch):
    async with postgres_engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    await _reissue_preserves_each_committed_generation(postgres_sessions, monkeypatch)


@pytest.mark.postgres
@pytest.mark.asyncio
async def test_postgres_scheduler_revalidates_renewal_and_quota(postgres_engine, postgres_sessions):
    async with postgres_engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    await _scheduler_revalidates_current_mutation_facts(postgres_sessions)
