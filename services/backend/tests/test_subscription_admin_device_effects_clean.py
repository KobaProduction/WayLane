from unittest.mock import AsyncMock, Mock
from uuid import UUID

import pytest

from app.subscription.application.admin_devices import UnknownDevice, delete_admin_device, resolve_device_owner
from app.subscription.application.device_removal import remove_device, reset_devices
from app.subscription.application.usage_reset import GlobalTrafficScopeRequired, reset_global_usage


@pytest.mark.asyncio
async def test_global_reset_refuses_to_write_or_reconcile_without_all_scope():
    port = Mock()
    port.can_reset_globally.return_value = False
    port.reset = AsyncMock()
    port.reconcile = AsyncMock()
    with pytest.raises(GlobalTrafficScopeRequired):
        await reset_global_usage(port)
    assert [call[0] for call in port.mock_calls] == ["can_reset_globally"]


@pytest.mark.asyncio
async def test_global_reset_reconciles_after_existing_reset_completion():
    port = Mock()
    port.can_reset_globally.return_value = True
    port.reset = AsyncMock()
    port.reconcile = AsyncMock()
    await reset_global_usage(port)
    assert [call[0] for call in port.mock_calls] == ["can_reset_globally", "reset", "reconcile"]


@pytest.mark.asyncio
async def test_admin_device_visibility_reuses_every_existing_scope():
    port = Mock()
    port.lookup = AsyncMock(side_effect=["read-view", "delete-view"])
    assert await resolve_device_owner(port, ("read", "delete")) == "delete-view"
    assert [call[0] for call in port.mock_calls] == ["require_subscription_read", "lookup", "lookup"]
    assert [item.args for item in port.lookup.await_args_list] == [("read",), ("delete",)]


@pytest.mark.asyncio
async def test_admin_delete_not_found_is_distinct_from_an_accepted_reset():
    port = Mock()
    port.delete = AsyncMock(return_value=False)
    with pytest.raises(UnknownDevice):
        await delete_admin_device(port, UUID(int=1), "fixture-device")
    port.delete.assert_awaited_once()


@pytest.fixture
def removal_port():
    port = Mock()
    port.delete_one = AsyncMock(return_value=1)
    port.delete_all = AsyncMock(return_value=3)
    port.enqueue = AsyncMock(return_value="local-outbox")
    port.commit = AsyncMock()
    return port


@pytest.mark.asyncio
async def test_remove_persists_event_then_dispatches_once_after_commit(removal_port):
    assert await remove_device(removal_port, "fixture-device") is True
    assert [call[0] for call in removal_port.mock_calls] == ["delete_one", "enqueue", "commit", "dispatch"]
    removal_port.enqueue.assert_awaited_once_with("device.removed", "fixture-device")


@pytest.mark.asyncio
async def test_reset_keeps_removed_count_and_does_not_dispatch_on_commit_failure(removal_port):
    removal_port.commit.side_effect = ValueError("aborted")
    with pytest.raises(ValueError, match="aborted"):
        await reset_devices(removal_port)
    removal_port.enqueue.assert_awaited_once_with("device.reset", None, {"removed_count": 3})
    removal_port.dispatch.assert_not_called()


@pytest.mark.asyncio
async def test_no_matching_device_still_commits_without_enqueuing(removal_port):
    removal_port.delete_one.return_value = 0
    assert await remove_device(removal_port, "fixture-device") is False
    assert [call[0] for call in removal_port.mock_calls] == ["delete_one", "commit"]
