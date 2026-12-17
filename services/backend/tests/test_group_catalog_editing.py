from unittest.mock import AsyncMock, Mock, call

import pytest

from app.group_catalog.application import GroupEditing
from app.group_catalog.domain import GroupAllocationError, GroupDetails, GroupDraft, GroupEntry, GroupMissing
from app.group_catalog.ports import GroupEditingStore, GroupReconciliation


@pytest.mark.asyncio
async def test_group_create_validates_inbounds_before_persisting():
    store = Mock(spec=GroupEditingStore)
    validate = AsyncMock()
    trace = Mock()
    trace.attach_mock(store, "store")
    trace.attach_mock(validate, "validate")
    store.create.return_value = 5
    store.details.return_value = GroupDetails(5, "new", ["native"], True, 0)
    draft = GroupDraft("new", ["native"], True)

    assert await GroupEditing(store, validate).create(draft) == store.details.return_value
    assert trace.mock_calls == [call.validate(["native"]), call.store.create(draft), call.store.details(5)]


@pytest.mark.asyncio
async def test_group_edit_denies_inaccessible_id_before_validating_update():
    store = Mock(spec=GroupEditingStore)
    validate = AsyncMock()
    with pytest.raises(GroupMissing):
        await GroupEditing(store, validate).modify(5, GroupDraft("name", ["bad-tag"], False), accessible=False)

    assert store.mock_calls == []
    validate.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize("fails", [False, True])
async def test_group_edit_allocates_before_commit_and_reconciles_after(fails):
    store = Mock(spec=GroupEditingStore)
    batch = Mock(spec=GroupReconciliation)
    validate = AsyncMock()
    trace = Mock()
    trace.attach_mock(store, "store")
    trace.attach_mock(batch, "batch")
    trace.attach_mock(validate, "validate")
    store.one.return_value = GroupEntry(4, "old", False)
    store.details.return_value = GroupDetails(4, "changed", ["native"], True, 11)
    store.reconcile_groups.return_value = batch
    draft = GroupDraft("changed", None, True)  # Keep the existing inbound binding.
    editor = GroupEditing(store, validate)
    if fails:
        batch.allocate.side_effect = GroupAllocationError("no free addresses")
        with pytest.raises(GroupAllocationError, match="no free addresses"):
            await editor.modify(4, draft, accessible=True)
    else:
        assert await editor.modify(4, draft, accessible=True) == store.details.return_value

    expected = [call.store.one(4), call.store.update(4, draft), call.store.reconcile_groups([4]), call.batch.allocate()]
    if not fails:
        expected += [call.store.commit(), call.batch.publish(), call.store.details(4)]
    assert trace.mock_calls == expected
