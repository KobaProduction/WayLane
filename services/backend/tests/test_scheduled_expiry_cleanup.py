"""Automatic cleanup uses status grace, not the explicit admin cleanup controls."""

import asyncio
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock, Mock, call
from uuid import uuid4

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.db.base import Base
from app.db.crud import subscription as crud
from app.db.models import Subscription, SubscriptionStatus
from app.db.subscription_reconcile import subscription_reconcile_state
from app.jobs import remove_expired_subscriptions as job
from app.subscription.application.expiry_cleanup import delete_due_subscriptions, dispatch_expired_deletions
from app.subscription.domain.expiry_cleanup import ExpiryCandidate
from app.subscription.ports.expiry_cleanup import ExpiryDeletionStore

NOW = datetime(2026, 1, 1, tzinfo=UTC)


class FixedClock(datetime):
    @classmethod
    def now(cls, tz=None):
        return NOW.replace(tzinfo=None) if tz is None else NOW.astimezone(tz)


@pytest.mark.asyncio
async def test_legacy_missing_timestamp_aborts_whole_batch_before_snapshot_or_delete():
    store = Mock(spec=ExpiryDeletionStore)
    store.candidates.return_value = [ExpiryCandidate(uuid4(), NOW, 0), ExpiryCandidate(uuid4(), None, 0)]
    with pytest.raises(AttributeError, match="replace"):
        await delete_due_subscriptions(store, False, clock=lambda: NOW)
    store.snapshot.assert_not_called()
    store.commit_deletion.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize("snapshot_fails", [False, True])
async def test_due_rows_are_snapshotted_before_any_commit(snapshot_fails):
    sid = uuid4()
    store = Mock(spec=ExpiryDeletionStore)
    store.candidates.return_value = [ExpiryCandidate(sid, NOW, 0)]
    store.snapshot.return_value = ["receipt"]
    expected = [call.candidates(True), call.snapshot([sid])]
    if snapshot_fails:
        store.snapshot.side_effect = RuntimeError("fixture snapshot unavailable")
        with pytest.raises(RuntimeError, match="fixture snapshot unavailable"):
            await delete_due_subscriptions(store, True, clock=lambda: NOW)
    else:
        assert await delete_due_subscriptions(store, True, clock=lambda: NOW) == ["receipt"]
        expected.append(call.commit_deletion([sid]))

    assert store.mock_calls == expected


@pytest.mark.asyncio
@pytest.mark.parametrize("fails", ["delete", "reconcile"])
async def test_failed_delete_or_reconcile_never_notifies(fails):
    delete_due = AsyncMock(return_value=["receipt"])
    reconcile = AsyncMock(return_value=None)
    notify = Mock()
    culprit = delete_due if fails == "delete" else reconcile
    culprit.side_effect = RuntimeError(f"fixture {fails} failed")
    with pytest.raises(RuntimeError, match=f"fixture {fails} failed"):
        await dispatch_expired_deletions(delete_due, reconcile, notify)
    delete_due.assert_awaited_once()
    assert reconcile.await_count == int(fails == "reconcile")
    notify.assert_not_called()


@pytest.mark.asyncio
async def test_scheduled_cleanup_respects_grace_and_notifies_only_after_commit_and_reconcile(tmp_path, monkeypatch):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'cleanup.sqlite3'}")
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    expired, limited, active = SubscriptionStatus.expired, SubscriptionStatus.limited, SubscriptionStatus.active
    specs = {
        "zero_boundary": (expired, 0, NOW),
        "zero_not_due": (expired, 0, NOW + timedelta(microseconds=1)),
        "negative_override": (expired, -1, NOW - timedelta(days=10)),
        "inherits_default": (expired, None, NOW - timedelta(days=1)),
        "limited": (limited, 0, NOW),
        "active": (active, 0, NOW - timedelta(days=10)),
    }
    ids = {name: uuid4() for name in specs}
    events = []
    expected_deleted = {ids["zero_boundary"]}

    reconcile_revisions = []

    async def reconcile(_subscription):
        async with sessions() as session:
            live = set((await session.scalars(select(Subscription.uuid))).all())
            revision = await session.scalar(select(subscription_reconcile_state.c.requested_revision))
        assert live == set(ids.values()) - expected_deleted
        reconcile_revisions.append(revision)
        events.append(("reconcile", None))

    async def notify(user, by):
        assert by is job.SYSTEM_ADMIN and user.status in (expired, limited)
        assert events and events[0] == ("reconcile", None)
        assert user.uuid in expected_deleted
        events.append(("notify", user.uuid))

    monkeypatch.setattr(crud, "datetime", FixedClock)
    monkeypatch.setattr(job, "GetDB", sessions)
    monkeypatch.setattr(job, "sync_subscription_access", reconcile)
    monkeypatch.setattr(job.notification, "remove_subscription", notify)
    monkeypatch.setattr(job.user_cleanup_settings, "autodelete_days", -1)
    monkeypatch.setattr(job.user_cleanup_settings, "include_limited_accounts", False)

    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        async with sessions() as session:
            for name, (status, grace, changed) in specs.items():
                session.add(Subscription(
                    uuid=ids[name], status=status, auto_delete_in_days=grace, last_status_change=changed,
                ))
            await session.commit()

        await job.remove_expired_subscriptions()
        await asyncio.sleep(0)
        assert events == [("reconcile", None), ("notify", ids["zero_boundary"])]

        events.clear()
        expected_deleted |= {ids["inherits_default"], ids["limited"]}
        monkeypatch.setattr(job.user_cleanup_settings, "autodelete_days", 1)
        monkeypatch.setattr(job.user_cleanup_settings, "include_limited_accounts", True)
        await job.remove_expired_subscriptions()
        await asyncio.sleep(0)
        assert events[0] == ("reconcile", None)
        assert len(events) == 3
        assert set(events[1:]) == {("notify", ids["inherits_default"]), ("notify", ids["limited"])}
        events.clear()
        await job.remove_expired_subscriptions()
        assert events == []
        assert reconcile_revisions == [1, 2]
    finally:
        await engine.dispose()
