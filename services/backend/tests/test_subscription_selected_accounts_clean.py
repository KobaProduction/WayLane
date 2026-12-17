from unittest.mock import AsyncMock, Mock
from uuid import uuid4

import pytest

from app.subscription.application.selected_accounts import (
    AccountRef,
    AccountView,
    remove_accounts,
    reset_accounts,
    rotate_accounts,
)
from app.subscription.domain.status_changes import CorePolicyRequired


class Port:
    def __init__(self):
        self.events = []
        self.rows = [AccountRef(uuid4(), "limited", False), AccountRef(uuid4(), "active", False)]
        self.notify = Mock(side_effect=lambda uuid, kind: self.events.append((kind, uuid)))

    async def select(self, ids, action):
        self.events.append((action, ids))
        return self.rows

    async def snapshot_before_delete(self):
        self.events.append("snapshot")

    async def delete(self):
        self.events.append("delete")

    async def removed(self, uuid):
        self.events.append(("removed", uuid))

    async def reset_usage(self):
        self.events.append("reset-commit")

    async def rotate_access(self):
        self.events.append("rotate-commit")

    async def sync_and_project(self):
        self.events.append("sync")
        return [AccountView(r.uuid, "active") for r in self.rows]


@pytest.mark.asyncio
async def test_delete_snapshots_before_commit_and_withdraws_all_after():
    port = Port()
    ids = [row.uuid for row in port.rows]
    assert await remove_accounts(port, ids) == ids
    assert port.events == [("delete", ids), "snapshot", "delete", *(("removed", uid) for uid in ids)]


@pytest.mark.asyncio
async def test_reset_emits_status_only_when_changed_after_single_commit_and_sync():
    port = Port()
    ids = [row.uuid for row in port.rows]
    assert await reset_accounts(port, ids, core_policy=False) == ids
    assert port.events == [("reset_usage", ids), "reset-commit", "sync", ("status", ids[0]),
                           ("reset", ids[0]), ("reset", ids[1])]


@pytest.mark.asyncio
async def test_reset_fences_entire_selection_before_any_commit():
    port = Port()
    port.rows.append(AccountRef(uuid4(), "active", True))
    ids = [row.uuid for row in port.rows]
    with pytest.raises(CorePolicyRequired):
        await reset_accounts(port, ids, core_policy=False)
    assert port.events == [("reset_usage", ids)]


@pytest.mark.asyncio
async def test_rotate_syncs_only_after_commit_and_never_notifies_on_error():
    port = Port()
    ids = [row.uuid for row in port.rows]
    assert await rotate_accounts(port, ids) == ids
    assert port.events == [("revoke_sub", ids), "rotate-commit", "sync", *(("revoked", uid) for uid in ids)]
    port.events.clear()
    port.rotate_access = AsyncMock(side_effect=RuntimeError("aborted"))
    with pytest.raises(RuntimeError, match="aborted"):
        await rotate_accounts(port, ids)
    assert port.events == [("revoke_sub", ids)]
