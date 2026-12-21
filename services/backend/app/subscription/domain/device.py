"""Effective device limits shared by subscription delivery, management and preview."""

from dataclasses import dataclass
from typing import Protocol


class DevicePolicy(Protocol):
    enabled: bool
    forced: bool
    fallback_limit: int | None


def device_limit(explicit: int | None, effective: DevicePolicy | None) -> int | None:
    if explicit is not None:
        return explicit
    if effective is None or not effective.enabled:
        return None
    return effective.fallback_limit


def tunnel_device_limit(maximum: int, effective_limit: int | None) -> int:
    """A positive HWID ceiling may narrow the per-subscription tunnel budget."""
    return min(maximum, effective_limit) if effective_limit and effective_limit > 0 else maximum


def requires_device(
    explicit: int | None, effective: DevicePolicy | None, *, manual: bool = False, require_manual: bool = True,
) -> bool:
    if effective is None or not effective.enabled or explicit == 0:
        return False
    forced = effective.forced and (not manual or require_manual)
    limit = device_limit(explicit, effective)
    return forced or (limit is not None and limit > 0)


class DeviceBoundsViolation(ValueError):
    pass


@dataclass(frozen=True)
class DeviceBounds:
    limit: int | None
    minimum: int | None
    maximum: int | None
    owner: bool

    def check(self) -> None:
        if self.owner or self.limit is None:
            return
        if self.minimum is not None and self.limit < self.minimum:
            raise DeviceBoundsViolation(f"HWID limit cannot be less than {self.minimum}")
        if self.maximum is not None and self.maximum > 0 and (self.limit > self.maximum or self.limit == 0):
            raise DeviceBoundsViolation(f"HWID limit cannot exceed {self.maximum}")
