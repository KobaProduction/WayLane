from dataclasses import replace
from datetime import UTC, datetime
from unittest.mock import AsyncMock, Mock

import pytest

from app.subscription.application.modify_account import modify_account, prepare_patch
from app.subscription.domain.device import DeviceBounds
from app.subscription.domain.write_limits import PatchLimitFacts, PatchLimits, plan_patch_limits


def make_port(core_changed):
    port = Mock()
    old_sig = ("uuid", b"before", ())
    new_sig = ("uuid", b"after", ()) if core_changed else old_sig
    port.require_manual_access = AsyncMock()
    port.signature = AsyncMock(side_effect=[old_sig, new_sig])
    port.prepare = AsyncMock()
    port.status.return_value = "active"
    port.write = AsyncMock()
    port.commit = AsyncMock()
    port.project = AsyncMock(return_value="view")
    return port


@pytest.mark.asyncio
@pytest.mark.parametrize(("core_policy", "changed", "redistribute"), [
    (True, True, False), (False, True, True), (False, False, False),
])
async def test_modify_does_not_duplicate_core_dispatch(core_policy, changed, redistribute):
    port = make_port(changed)
    assert await modify_account(port, skip_role_limits=False, core_policy=core_policy) == "view"
    assert [call[0] for call in port.mock_calls] == [
        "require_authority", "require_manual_access", "signature", "prepare",
        "require_authority", "status", "write", *([] if core_policy else ["signature"]),
        "commit", "project", "notify",
    ]
    port.commit.assert_awaited_once_with(redistribute=redistribute, core_policy=core_policy)
    port.project.assert_awaited_once_with(redistribute=redistribute)
    port.notify.assert_called_once_with("view", old_status="active")


@pytest.mark.asyncio
async def test_modify_aborted_write_never_projects_or_notifies():
    port = make_port(True)
    port.write.side_effect = ValueError("aborted")
    with pytest.raises(ValueError, match="aborted"):
        await modify_account(port, skip_role_limits=True, core_policy=False)
    port.require_manual_access.assert_not_awaited()
    port.commit.assert_not_awaited()
    port.project.assert_not_awaited()
    port.notify.assert_not_called()


def test_patch_finite_flags_distinguish_omission_explicit_unlimited_and_status_change():
    stored = datetime(2026, 12, 1, tzinfo=UTC)
    unchanged = PatchLimitFacts(
        fields=frozenset(), data=None, status=None, expiry=None, hold_duration=None,
        current_expiry=stored, current_hold_duration=100,
    )
    assert plan_patch_limits(unchanged) == PatchLimits(None, None, False, False, False, False)
    assert plan_patch_limits(replace(unchanged, status="active")) == PatchLimits(
        stored, None, False, True, False, False,
    )
    assert plan_patch_limits(replace(unchanged, status="on_hold", expiry=stored)) == PatchLimits(
        None, 100, False, True, True, False,
    )
    explicit = replace(
        unchanged, fields=frozenset({"expire", "data_limit", "on_hold_timeout", "hwid_limit"}), expiry=0, data=0,
    )
    assert plan_patch_limits(explicit) == PatchLimits(0, None, True, True, True, True)

@pytest.mark.asyncio
async def test_patch_preparation_preserves_checks_and_effect_order():
    bounds = DeviceBounds(2, 1, 4, False)
    hooks = Mock()
    hooks.resolve_device_bounds = AsyncMock(return_value=(True, 2, bounds))
    hooks.require_device_capacity = AsyncMock()
    hooks.enforce_role_limits = AsyncMock()
    hooks.check_device_bounds = AsyncMock()
    hooks.validate_groups = AsyncMock(return_value=[])
    hooks.validate_plan = AsyncMock()
    hooks.prepare_proxy = AsyncMock()
    names = (
        "resolve_device_bounds", "require_device_capacity", "enforce_role_limits", "check_device_bounds",
        "validate_groups", "validate_plan", "prepare_proxy",
    )
    callbacks = {name: getattr(hooks, name) for name in names}
    assert await prepare_patch(**callbacks, skip_role_limits=False) == []
    assert [call[0] for call in hooks.mock_calls] == list(names)
    hooks.check_device_bounds.assert_awaited_once_with(bounds)
    hooks.prepare_proxy.assert_awaited_once_with([])
    hooks.reset_mock()
    hooks.require_device_capacity.side_effect = ValueError("device count")
    with pytest.raises(ValueError, match="device count"):
        await prepare_patch(**callbacks, skip_role_limits=True)
    assert [call[0] for call in hooks.mock_calls] == list(names[:2])
