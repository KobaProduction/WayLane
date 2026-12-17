from unittest.mock import AsyncMock, Mock

import pytest

from app.subscription.application.template_lifecycle import create_template, delete_template, update_template


@pytest.fixture
def port():
    store = Mock()
    store.validate_new_groups = AsyncMock()
    store.create = AsyncMock(return_value="new")
    store.lookup = AsyncMock(return_value="original")
    store.validate_changed_groups = AsyncMock()
    store.update = AsyncMock(return_value="saved")
    store.delete = AsyncMock()
    return store


@pytest.mark.asyncio
async def test_create_groups_precede_commit_and_notice(port):
    assert await create_template(port) == "new"
    assert [call[0] for call in port.mock_calls] == ["validate_new_groups", "create", "created"]


@pytest.mark.asyncio
@pytest.mark.parametrize("changes_groups", [False, True])
async def test_update_authorizes_existing_row_before_optional_group_changes(port, changes_groups):
    port.edits_groups.return_value = changes_groups
    assert await update_template(port) == "saved"
    assert [call[0] for call in port.mock_calls] == [
        "lookup", "edits_groups", *(["validate_changed_groups"] if changes_groups else []), "update", "updated",
    ]
    if changes_groups:
        port.validate_changed_groups.assert_awaited_once_with("original")
    port.update.assert_awaited_once_with("original")
    port.updated.assert_called_once_with("saved")


@pytest.mark.asyncio
async def test_delete_looks_up_access_and_publishes_only_after_commit(port):
    await delete_template(port)
    assert [call[0] for call in port.mock_calls] == ["lookup", "delete", "removed"]
    port.removed.assert_called_once_with("original")


@pytest.mark.asyncio
async def test_template_write_failure_does_not_publish(port):
    port.create.side_effect = ValueError("aborted")
    with pytest.raises(ValueError, match="aborted"):
        await create_template(port)
    port.created.assert_not_called()
