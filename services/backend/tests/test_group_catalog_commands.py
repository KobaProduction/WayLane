from unittest.mock import AsyncMock, Mock, call

import pytest

from app.group_catalog.application import GroupCommands
from app.group_catalog.domain import (
    GroupAllocationError,
    GroupAssigned,
    GroupDetails,
    GroupEntry,
    GroupMissing,
    GroupSelection,
)
from app.group_catalog.ports import GroupCommandStore, GroupReconciliation


@pytest.mark.asyncio
async def test_group_lookup_does_not_read_denied_id():
    store = AsyncMock(spec=GroupCommandStore)
    with pytest.raises(GroupMissing):
        await GroupCommands(store).delete_one(3, accessible=False)

    assert store.mock_calls == []


@pytest.mark.asyncio
async def test_group_bulk_rejects_all_if_missing_or_protected():
    store = AsyncMock(spec=GroupCommandStore)
    store.selected.return_value = [GroupSelection(GroupEntry(3, "visible", False), object())]

    with pytest.raises(GroupMissing):
        await GroupCommands(store).delete_selected([3, 5], [3])

    assert store.mock_calls == [call.selected([3])]
    store.reset_mock()
    store.lock_and_check_assignments.return_value = True

    with pytest.raises(GroupAssigned):
        await GroupCommands(store).delete_selected([3], [3])

    assert store.mock_calls == [call.selected([3]), call.lock_and_check_assignments([3])]


@pytest.mark.asyncio
@pytest.mark.parametrize("fails", [False, True])
async def test_group_state_only_publishes_changes_after_allocation_and_commit(fails):
    store = AsyncMock(spec=GroupCommandStore)
    batch = AsyncMock(spec=GroupReconciliation)
    trace = Mock()
    trace.attach_mock(store, "store")
    trace.attach_mock(batch, "batch")
    changed = GroupSelection(GroupEntry(4, "changed", False), object())
    persisted = GroupDetails(4, "changed", ["native"], True, 2)
    store.selected.return_value = [GroupSelection(GroupEntry(3, "already disabled", True), object()), changed]
    store.stage_disabled.return_value = [persisted]
    store.reconcile_groups.return_value = batch
    command = GroupCommands(store)

    if fails:
        batch.allocate.side_effect = GroupAllocationError("no free addresses")
        with pytest.raises(GroupAllocationError, match="no free addresses"):
            await command.set_disabled([3, 4], [3, 4], is_disabled=True)
    else:
        assert await command.set_disabled([3, 4], [3, 4], is_disabled=True) == [persisted]

    expected = [
        call.store.selected([3, 4]),
        call.store.stage_disabled([changed], True),
        call.store.reconcile_groups([4]),
        call.batch.allocate(),
    ]
    if not fails:
        expected += [call.store.commit(), call.batch.publish()]
    assert trace.mock_calls == expected


@pytest.mark.asyncio
async def test_group_idempotent_state_no_reconcile_publish_or_commit():
    store = AsyncMock(spec=GroupCommandStore)
    store.selected.return_value = [GroupSelection(GroupEntry(3, "already enabled", False), object())]
    store.stage_disabled.return_value = []

    assert await GroupCommands(store).set_disabled([3], [3], is_disabled=False) == []

    assert store.mock_calls == [call.selected([3]), call.stage_disabled([], False)]
