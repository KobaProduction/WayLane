"""The device store cannot dispatch before registration and its outbox commit."""
from unittest.mock import AsyncMock, Mock

import pytest

from app.subscription.application.device_registration import register_device
from app.subscription.domain.device_admission import PresentedDevice


def _registry(*, existing=None, count=0):
    port = Mock()
    port.begin = AsyncMock()
    port.lock_device = AsyncMock(return_value=existing)
    port.count = AsyncMock(return_value=count)
    port.record_limit = AsyncMock(return_value="limit-event")
    port.register = AsyncMock(return_value="update-event")
    port.commit = AsyncMock()
    return port


@pytest.mark.asyncio
async def test_new_device_at_cap_commits_only_limit_event():
    port = _registry(count=2)
    assert not await register_device(port, "test-device", PresentedDevice("test-device", None, None, None), limit=2)
    assert [call[0] for call in port.mock_calls] == ["begin", "lock_device", "count", "record_limit", "commit", "dispatch"]
    port.record_limit.assert_awaited_once_with(2)
    port.dispatch.assert_called_once_with("limit-event")


@pytest.mark.asyncio
async def test_known_device_does_not_consume_a_new_slot_and_dispatch_waits_for_commit():
    existing = Mock()
    port = _registry(existing=existing, count=2)
    presented = PresentedDevice("test-device", "fixture", None, None)
    assert await register_device(port, presented.hwid, presented, limit=2)
    assert [call[0] for call in port.mock_calls] == ["begin", "lock_device", "register", "commit", "dispatch"]
    port.register.assert_awaited_once_with(presented.hwid, presented, existing)
    port.reset_mock()
    port.commit.side_effect = RuntimeError("rolled back")
    with pytest.raises(RuntimeError, match="rolled back"):
        await register_device(port, presented.hwid, presented, limit=2)
    port.dispatch.assert_not_called()
