from dataclasses import replace
from datetime import UTC, datetime, timedelta, timezone
from unittest.mock import AsyncMock

import pytest

from app.subscription.application.policy import update_policy
from app.subscription.domain.policy import PolicyRejected, PolicyRejection, PolicySnapshot, PolicyUpdate

CURRENT = PolicySnapshot(4, frozenset({1, 2}), datetime(2026, 12, 1, tzinfo=UTC), None, 7, True, True)


@pytest.fixture
def port():
    store = AsyncMock()
    store.lock_and_read.return_value = CURRENT
    store.project.return_value = "view"
    return store


@pytest.mark.asyncio
async def test_equivalent_replay_reconciles_without_commit(port):
    fields = frozenset({"expire_at", "group_ids", "traffic_limit", "enabled"})
    same_time = CURRENT.expiry.astimezone(timezone(timedelta(hours=3)))
    request = PolicyUpdate(4, fields, (2, 1), same_time, 0, enabled=None)
    assert await update_policy(port, request) == "view"
    assert [call[0] for call in port.mock_calls] == ["lock_and_read", "reconcile", "project"]


@pytest.mark.asyncio
@pytest.mark.parametrize(("current", "draft", "reason"), [
    (replace(CURRENT, visible_for_entitlement=False), PolicyUpdate(3, frozenset()), PolicyRejection.hidden),
    (CURRENT, PolicyUpdate(3, frozenset({"group_ids"})), PolicyRejection.stale),
    (CURRENT, PolicyUpdate(4, frozenset({"group_ids"})), PolicyRejection.null_groups),
    (CURRENT, PolicyUpdate(4, frozenset({"device_limit"})), PolicyRejection.conflict),
])
async def test_invalid_request_never_commits_or_reconciles(port, current, draft, reason):
    port.lock_and_read.return_value = current
    with pytest.raises(PolicyRejected) as exc:
        await update_policy(port, draft)
    assert exc.value.reason == reason
    assert [call[0] for call in port.mock_calls] == ["lock_and_read"]


@pytest.mark.asyncio
@pytest.mark.parametrize(("current_enabled", "enabled", "write_enabled"), [
    (True, True, None), (False, True, True), (False, False, False), (True, False, False),
])
async def test_new_policy_commits_once_then_reconciles(port, current_enabled, enabled, write_enabled):
    port.lock_and_read.return_value = replace(CURRENT, enabled=current_enabled)
    request = PolicyUpdate(5, frozenset({"device_limit", "enabled"}), enabled=enabled)
    assert await update_policy(port, request) == "view"
    assert [call[0] for call in port.mock_calls] == [
        "lock_and_read", "commit_revision", "refresh", "reconcile", "project",
    ]
    port.commit_revision.assert_awaited_once_with(request, write_enabled)


@pytest.mark.asyncio
async def test_failed_commit_never_dispatches(port):
    port.commit_revision.side_effect = RuntimeError("rolled back")
    with pytest.raises(RuntimeError, match="rolled back"):
        await update_policy(port, PolicyUpdate(5, frozenset()))
    port.reconcile.assert_not_awaited()
