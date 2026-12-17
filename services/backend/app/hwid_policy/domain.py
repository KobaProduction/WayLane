from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum


class HWIDMode(StrEnum):
    DISABLED = "disabled"
    USE_GLOBAL = "use_global"
    OVERRIDE = "override"


@dataclass(frozen=True)
class DeviceLimits:
    fallback: int | None
    minimum: int | None
    maximum: int | None

    def with_fallbacks(self, defaults: DeviceLimits) -> DeviceLimits:
        return DeviceLimits(
            self.fallback if self.fallback is not None else defaults.fallback,
            self.minimum if self.minimum is not None else defaults.minimum,
            self.maximum if self.maximum is not None else defaults.maximum,
        )


@dataclass(frozen=True)
class DevicePolicy:
    enabled: bool
    forced: bool
    require_hwid_for_manual_sub: bool
    limits: DeviceLimits


def effective_device_policy(
    global_policy: DevicePolicy,
    mode: HWIDMode,
    role_forced: bool,
    role_limits: DeviceLimits,
) -> DevicePolicy | None:
    if mode == HWIDMode.DISABLED:
        return None
    if mode == HWIDMode.USE_GLOBAL:
        return global_policy
    return DevicePolicy(True, role_forced, False, role_limits.with_fallbacks(global_policy.limits))
