"""Validate role settings without changing device policy defaults."""

import pytest

from app.hwid_policy.adapters import resolve_effective_hwid_settings
from app.models.admin_role import RoleHWIDSettings
from app.models.settings import HWIDSettings


@pytest.mark.parametrize("role", [None, {}, {"mode": "bad"}, {"mode": "use_global", "forced": False}])
def test_absent_invalid_and_global_roles_reuse_global_policy(role):
    defaults = HWIDSettings(enabled=False, forced=True, require_hwid_for_manual_sub=True, fallback_limit=4)
    assert resolve_effective_hwid_settings(defaults, role) is defaults


def test_disabled_and_override_preserve_role_policy_semantics():
    defaults = HWIDSettings(enabled=False, forced=True, require_hwid_for_manual_sub=True, fallback_limit=4, max_limit=9)
    assert resolve_effective_hwid_settings(defaults, {"mode": "disabled"}) is None
    role = RoleHWIDSettings.model_validate({"mode": "override", "enabled": False, "min_limit": 0})
    assert resolve_effective_hwid_settings(defaults, role) == HWIDSettings(fallback_limit=4, min_limit=0, max_limit=9)
