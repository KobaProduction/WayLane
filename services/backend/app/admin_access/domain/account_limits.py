"""Pure administrator traffic-limit transitions, independent of persistence or clocks."""
from dataclasses import dataclass


@dataclass(frozen=True)
class LimitChange:
    data_limit: int | None
    status: str
    used_percent: float


def change_limit(*, requested: int, used: int, status: str) -> LimitChange:
    limit = requested if requested > 0 else None
    next_status = status
    if status != "disabled":
        next_status = "limited" if limit is not None and used >= limit else "active"
    return LimitChange(limit, next_status, used * 100 / limit if limit else 0)


@dataclass(frozen=True)
class UsageReset:
    archived_bytes: int
    status: str


def reset_usage(*, used: int, status: str) -> UsageReset | None:
    if used == 0:
        return None
    return UsageReset(used, "active" if status == "limited" else status)
