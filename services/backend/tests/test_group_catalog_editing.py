from unittest.mock import AsyncMock, Mock, call

import pytest

from app.group_catalog.adapters import group_response
from app.group_catalog.application import GroupEditing
from app.group_catalog.domain import GroupAllocationError, GroupCountScope, GroupDetails, GroupDraft, GroupMissing
from app.group_catalog.ports import EditableGroup, GroupEditingStore, GroupReconciliation


@pytest.mark.asyncio
async def test_group_create_validates_inbounds_before_persisting():
    store = Mock(spec=GroupEditingStore)
    validate = AsyncMock()
    trace = Mock()
    trace.attach_mock(store, "store")
    trace.attach_mock(validate, "validate")
    store.create.return_value = GroupDetails(5, "new", ["native"], True, 0)
    draft = GroupDraft("new", ["native"], True)

    assert await GroupEditing(store, validate).create(draft) == store.create.return_value
    assert trace.mock_calls == [call.validate(["native"]), call.store.create(draft)]


def test_group_wire_response_keeps_existing_count_name():
    response = group_response(
        GroupDetails(1, "example", ["native"], False, 6), scope=GroupCountScope.all, count=6,
    ).model_dump(mode="json")
    assert response["total_users"] == 6 and "total_subscriptions" not in response
    assert response["count_scope"] == "all"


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
    group = Mock(spec=EditableGroup)
    batch = Mock(spec=GroupReconciliation)
    validate = AsyncMock()
    trace = Mock()
    trace.attach_mock(store, "store")
    trace.attach_mock(group, "group")
    trace.attach_mock(batch, "batch")
    trace.attach_mock(validate, "validate")
    store.editable.return_value = group
    group.details.return_value = GroupDetails(4, "changed", ["native"], True, 11)
    store.reconcile_groups.return_value = batch
    draft = GroupDraft("changed", None, True)  # Keep the existing inbound binding.
    editor = GroupEditing(store, validate)
    if fails:
        batch.allocate.side_effect = GroupAllocationError("no free addresses")
        with pytest.raises(GroupAllocationError, match="no free addresses"):
            await editor.modify(4, draft, accessible=True)
    else:
        assert await editor.modify(4, draft, accessible=True) == group.details.return_value

    expected = [call.store.editable(4), call.group.update(draft), call.store.reconcile_groups([4]), call.batch.allocate()]
    if not fails:
        expected += [call.store.commit(), call.batch.publish(), call.group.details()]
    assert trace.mock_calls == expected
