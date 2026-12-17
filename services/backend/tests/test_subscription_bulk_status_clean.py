from dataclasses import replace
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock, Mock
from uuid import uuid4

import pytest

from app.subscription.application.bulk_status import toggle_account, toggle_accounts
from app.subscription.domain.status_changes import AccountState, CorePolicyRequired

NOW = datetime(2030, 1, 1, tzinfo=UTC)


def state(status="active", **changes):
    return replace(AccountState(uuid4(), status, False, None, None, 0, None), **changes)


class Port:
    def __init__(self, rows):
        self.rows = rows
        self.visible_for_update = AsyncMock(return_value=rows)
        self.persist = AsyncMock()
        self.synchronize = AsyncMock()
        self.notify = Mock()


@pytest.mark.asyncio
async def test_core_fence_includes_unchanged_rows_before_any_write():
    rows = [state(), state("disabled", managed=True)]
    port = Port(rows)
    with pytest.raises(CorePolicyRequired):
        await toggle_accounts(port, [r.uuid for r in rows], disabled=True, core_policy=False, clock=lambda: NOW)
    port.persist.assert_not_awaited()
    port.synchronize.assert_not_awaited()


@pytest.mark.asyncio
async def test_batch_is_committed_before_sync_and_notifications_reflect_reloaded_states():
    active = state()
    expired = state("disabled", expires=NOW - timedelta(seconds=1))
    held = state("disabled", hold_seconds=0)
    port = Port([active, expired, held])
    calls = []

    async def persist(changes, stamp):
        calls.append(("commit", stamp))
        assert [(c.uuid, c.target) for c in changes] == [(expired.uuid, "expired"), (held.uuid, "on_hold")]

    async def sync(ids):
        calls.append(("sync", ids))
        return [(expired.uuid, "disabled"), (held.uuid, "on_hold")]

    port.persist.side_effect = persist
    port.synchronize.side_effect = sync
    ids = await toggle_accounts(port, [r.uuid for r in port.rows], disabled=False, core_policy=False, clock=lambda: NOW)
    assert ids == [expired.uuid, held.uuid]
    assert calls == [("commit", NOW), ("sync", ids)]
    port.notify.assert_called_once_with(held.uuid, "disabled", "on_hold")


@pytest.mark.asyncio
async def test_failed_commit_never_synchronizes_or_notifies():
    row = state()
    port = Port([row])
    port.persist.side_effect = RuntimeError("store unavailable")
    with pytest.raises(RuntimeError, match="store unavailable"):
        await toggle_accounts(port, [row.uuid], disabled=True, core_policy=False, clock=lambda: NOW)
    port.synchronize.assert_not_awaited()
    port.notify.assert_not_called()


@pytest.mark.asyncio
async def test_idempotent_toggle_performs_no_write():
    row = state("disabled")
    port = Port([row])
    assert await toggle_accounts(port, [row.uuid], disabled=True, core_policy=False, clock=lambda: NOW) == []
    port.persist.assert_not_awaited()
    port.synchronize.assert_not_awaited()

@pytest.mark.asyncio
async def test_single_noop_still_returns_synced_view_and_does_not_commit():
    row = state("disabled")
    port = Mock()
    port.current.return_value = row
    port.persist = AsyncMock()
    port.synchronize = AsyncMock(return_value=row)
    assert await toggle_account(port, disabled=True, clock=lambda: NOW) is row
    port.persist.assert_not_awaited()
    port.synchronize.assert_awaited_once()
    port.notify.assert_not_called()


@pytest.mark.asyncio
async def test_single_enforces_core_ownership_on_noop_before_sync():
    port = Mock()
    port.current.return_value = state("disabled", managed=True)
    port.synchronize = AsyncMock()
    with pytest.raises(CorePolicyRequired):
        await toggle_account(port, disabled=True, clock=lambda: NOW)
    port.synchronize.assert_not_awaited()
