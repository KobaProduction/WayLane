"""Limits applied to subscription writes by non-owner operators."""

from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime
from typing import Protocol


class RoleLimits(Protocol):
    max_users: int | None
    data_limit_min: int | None
    data_limit_max: int | None
    expire_min: int | None
    expire_max: int | None
    on_hold_timeout_min: int | None
    on_hold_timeout_max: int | None
    min_hwid_per_user: int | None
    max_hwid_per_user: int | None


@dataclass(frozen=True, kw_only=True)
class WriteDraft:
    data: int | None = None
    expire: datetime | int | None = None
    on_hold: bool = False
    hold_duration: int | None = None
    hold_timeout: datetime | int | None = None
    devices: int | None = None
    finite_data: bool = True
    finite_expire: bool = True
    finite_timeout: bool = True
    finite_devices: bool = True
    forbidden_reset: bool = False
    forbidden_plan: bool = False


class LimitViolation(Exception):
    def __init__(self, field: str, reason: str, bound: int):
        super().__init__(field, reason, bound)
        self.field, self.reason, self.bound = field, reason, bound


class FeatureForbidden(Exception):
    pass


def _bounds(field: str, value: float, lower: int | None, upper: int | None) -> None:
    if lower is not None and value < lower:
        raise LimitViolation(field, "below", lower)
    if upper is not None and value > upper:
        raise LimitViolation(field, "above", upper)


def _require_finite(field: str, unlimited: bool, upper: int | None, required: bool) -> None:
    if required and unlimited and upper is not None:
        raise LimitViolation(field, "unlimited", upper)


def _validate_quota(draft: WriteDraft, limits: RoleLimits) -> None:
    _require_finite("data", draft.data is None or draft.data <= 0, limits.data_limit_max, draft.finite_data)
    if draft.data is not None and draft.data > 0:
        _bounds("data", draft.data, limits.data_limit_min, limits.data_limit_max)


def _validate_expiry(
    draft: WriteDraft, limits: RoleLimits, to_time: Callable[[int | datetime], datetime],
    clock: Callable[[], datetime], reference: datetime | None,
) -> None:
    if draft.on_hold:
        _require_finite("duration", draft.hold_duration is None or draft.hold_duration <= 0,
                        limits.expire_max, draft.finite_expire)
    else:
        _require_finite("expire", not draft.expire, limits.expire_max, draft.finite_expire)
    if draft.expire:
        _bounds("expire", (to_time(draft.expire) - (reference or clock())).total_seconds(),
                limits.expire_min, limits.expire_max)
    if draft.hold_duration:
        _bounds("duration", draft.hold_duration, limits.expire_min, limits.expire_max)


def _validate_timeout(
    draft: WriteDraft, limits: RoleLimits, to_time: Callable[[int | datetime], datetime],
    clock: Callable[[], datetime],
) -> None:
    _require_finite("timeout", not draft.hold_timeout, limits.on_hold_timeout_max, draft.finite_timeout)
    if timeout := draft.hold_timeout:
        seconds = (to_time(timeout) - clock()).total_seconds() if isinstance(timeout, datetime) else timeout
        _bounds("timeout", seconds, limits.on_hold_timeout_min, limits.on_hold_timeout_max)


def _validate_devices(draft: WriteDraft, limits: RoleLimits) -> None:
    _require_finite("devices", draft.devices is None or draft.devices <= 0,
                    limits.max_hwid_per_user, draft.finite_devices)
    if draft.devices is not None:
        _bounds("devices", draft.devices, limits.min_hwid_per_user, limits.max_hwid_per_user)


def validate_limits(
    draft: WriteDraft, limits: RoleLimits, *, to_time: Callable[[int | datetime], datetime],
    clock: Callable[[], datetime], reference: datetime | None,
) -> None:
    _validate_quota(draft, limits)
    _validate_expiry(draft, limits, to_time, clock, reference)
    _validate_timeout(draft, limits, to_time, clock)
    _validate_devices(draft, limits)
    if draft.forbidden_reset:
        raise FeatureForbidden("Reset strategy")
    if draft.forbidden_plan:
        raise FeatureForbidden("Next plan")


@dataclass(frozen=True, kw_only=True)
class PatchLimitFacts:
    fields: frozenset[str]
    data: int | None
    status: str | None
    expiry: datetime | int | None
    hold_duration: int | None
    current_expiry: datetime | None
    current_hold_duration: int | None


@dataclass(frozen=True)
class PatchLimits:
    expiry: datetime | int | None
    hold_duration: int | None
    require_data: bool
    require_expiry: bool
    require_timeout: bool
    require_devices: bool


def plan_patch_limits(facts: PatchLimitFacts) -> PatchLimits:
    fields = facts.fields
    becoming_usable = facts.status in ("active", "on_hold")
    becoming_held = facts.status == "on_hold"
    expiry, duration = facts.expiry, facts.hold_duration
    if becoming_held:
        expiry = None
        if duration is None:
            duration = facts.current_hold_duration
    elif becoming_usable and expiry is None:
        expiry = facts.current_expiry

    expiry_changed = "expire" in fields and facts.expiry is not None
    duration_changed = "on_hold_expire_duration" in fields and facts.hold_duration is not None
    return PatchLimits(
        expiry, duration, "data_limit" in fields and facts.data is not None,
        expiry_changed or becoming_usable or duration_changed,
        "on_hold_timeout" in fields or becoming_held, "hwid_limit" in fields,
    )
