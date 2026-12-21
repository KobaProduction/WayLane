"""Map persisted panel and role settings to the effective subscription device policy."""

from app.hwid_policy.domain import DeviceLimits, DevicePolicy, HWIDMode, effective_device_policy
from app.models.admin_role import RoleHWIDSettings
from app.models.settings import HWIDSettings


def _validated_role(role_hwid: RoleHWIDSettings | dict | None) -> RoleHWIDSettings | None:
    if not isinstance(role_hwid, dict):
        return role_hwid
    if not role_hwid:
        return None
    try:
        return RoleHWIDSettings.model_validate(role_hwid)
    except Exception:
        return None


def _limits(settings: HWIDSettings | RoleHWIDSettings) -> DeviceLimits:
    return DeviceLimits(settings.fallback_limit, settings.min_limit, settings.max_limit)


def resolve_effective_hwid_settings(
    global_hwid: HWIDSettings, role_hwid: RoleHWIDSettings | dict | None
) -> HWIDSettings | None:
    role = _validated_role(role_hwid)
    if role is None:
        return global_hwid
    defaults = DevicePolicy(
        global_hwid.enabled, global_hwid.forced, global_hwid.require_hwid_for_manual_sub, _limits(global_hwid),
    )
    mode = getattr(role, "mode", HWIDMode.USE_GLOBAL)
    policy = effective_device_policy(defaults, mode, role.forced, _limits(role))
    if policy is defaults:
        return global_hwid
    if policy is None:
        return None
    return HWIDSettings(
        wireguard_device_limit=global_hwid.wireguard_device_limit,
        enabled=policy.enabled, forced=policy.forced, require_hwid_for_manual_sub=policy.require_hwid_for_manual_sub,
        fallback_limit=policy.limits.fallback, min_limit=policy.limits.minimum, max_limit=policy.limits.maximum,
    )
