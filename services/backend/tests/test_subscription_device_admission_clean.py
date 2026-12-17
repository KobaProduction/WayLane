from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest

from app.subscription.application.device_admission import admit_device
from app.subscription.domain.device_admission import DeviceAdmissionDenied, DeviceRejection, PresentedDevice

NOW = datetime(2026, 12, 17, tzinfo=UTC)
PRESENTED = PresentedDevice("fixture-device", None, None, None)


@pytest.mark.asyncio
async def test_required_missing_identity_never_uses_registry():
    registry = AsyncMock()
    with pytest.raises(DeviceAdmissionDenied) as exc:
        await admit_device(
            registry, PresentedDevice(None, None, None, None),
            limit=3, require_hwid=lambda: True, clock=lambda: NOW,
        )
    assert exc.value.reason is DeviceRejection.identity_required
    assert registry.mock_calls == []


@pytest.mark.asyncio
@pytest.mark.parametrize(("seconds", "new_os", "write"), [
    (299, None, False), (299, "updated fixture", True), (300, None, True),
])
async def test_fresh_observation_deduplicates_only_when_metadata_is_unchanged(seconds, new_os, write):
    registry = AsyncMock()
    registry.find.return_value = SimpleNamespace(
        last_used_at=(NOW - timedelta(seconds=seconds)).replace(tzinfo=None),
        device_os="fixture", os_version="one", device_model="fixture",
    )
    registry.register.return_value = True
    required = Mock(return_value=True)
    observed = PresentedDevice(PRESENTED.hwid, new_os, None, None)
    await admit_device(registry, observed, limit=3, require_hwid=required, clock=lambda: NOW)
    required.assert_not_called()
    registry.find.assert_awaited_once_with(PRESENTED.hwid)
    if write:
        registry.register.assert_awaited_once_with(PRESENTED.hwid, observed, limit=3)
    else:
        registry.register.assert_not_awaited()


@pytest.mark.asyncio
async def test_atomic_registry_failure_preserves_device_cap_denial():
    registry = AsyncMock()
    registry.find.return_value = None
    registry.register.return_value = False
    with pytest.raises(DeviceAdmissionDenied) as exc:
        await admit_device(registry, PRESENTED, limit=1, require_hwid=lambda: True, clock=lambda: NOW)
    assert exc.value.reason is DeviceRejection.cap_reached
    assert [call[0] for call in registry.mock_calls] == ["find", "register"]
