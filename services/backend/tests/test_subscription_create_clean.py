from unittest.mock import AsyncMock

import pytest

from app.subscription.application.create_account import create_account
from app.subscription.domain.device import DeviceBounds, DeviceBoundsViolation


@pytest.fixture
def port():
    store = AsyncMock()
    store.device_bounds.return_value = DeviceBounds(3, 1, 5, False)
    store.publish.return_value = "created"
    return store


@pytest.mark.asyncio
async def test_create_checks_quota_before_insert_and_publishes_only_after_insert(port):
    assert await create_account(port) == "created"
    assert [call[0] for call in port.mock_calls] == [
        "require_manual_access", "device_bounds", "check_role_limits", "prepare", "insert", "publish",
    ]
    port.check_role_limits.assert_awaited_once_with(3)


@pytest.mark.asyncio
async def test_skip_role_limits_does_not_skip_device_bounds(port):
    port.device_bounds.return_value = DeviceBounds(0, None, 5, False)
    with pytest.raises(DeviceBoundsViolation, match="cannot exceed 5"):
        await create_account(port, skip_role_limits=True)
    assert [call[0] for call in port.mock_calls] == ["device_bounds"]


@pytest.mark.asyncio
async def test_insert_error_never_publishes(port):
    port.insert.side_effect = ValueError("aborted")
    with pytest.raises(ValueError, match="aborted"):
        await create_account(port)
    port.publish.assert_not_awaited()


@pytest.mark.parametrize(("bounds", "message"), [
    (DeviceBounds(0, 1, None, False), "cannot be less than 1"),
    (DeviceBounds(0, None, 5, False), "cannot exceed 5"),
    (DeviceBounds(6, None, 5, False), "cannot exceed 5"),
    (DeviceBounds(0, 0, 0, False), None),
    (DeviceBounds(5, 1, 5, False), None),
    (DeviceBounds(None, 1, 5, False), None),
    (DeviceBounds(6, 1, 5, True), None),
])
def test_device_bound_compatibility(bounds, message):
    if message is None:
        bounds.check()
    else:
        with pytest.raises(DeviceBoundsViolation, match=message):
            bounds.check()
