"""Plan a revision-fenced policy projection without HTTP or persistence dependencies."""

from dataclasses import dataclass
from datetime import UTC, datetime
from enum import StrEnum


class PolicyRejection(StrEnum):
    hidden = "hidden"
    stale = "stale"
    null_groups = "null_groups"
    conflict = "conflict"


class PolicyRejected(Exception):
    def __init__(self, reason: PolicyRejection):
        self.reason = reason
        super().__init__(reason.value)


@dataclass(frozen=True)
class PolicySnapshot:
    revision: int
    group_ids: frozenset[int]
    expiry: datetime | None
    traffic_limit: int | None
    device_limit: int | None
    enabled: bool
    visible_for_entitlement: bool


@dataclass(frozen=True)
class PolicyUpdate:
    revision: int
    fields: frozenset[str]
    group_ids: tuple[int, ...] | None = None
    expire_at: datetime | None = None
    traffic_limit: int | None = None
    device_limit: int | None = None
    enabled: bool | None = None


def _same_expiry(stored: datetime | None, requested: datetime | None) -> bool:
    if stored is None or requested is None:
        return stored is requested
    return stored.astimezone(UTC) == requested.astimezone(UTC)


def _matches(current: PolicySnapshot, request: PolicyUpdate) -> bool:
    fields = request.fields
    return (
        ("group_ids" not in fields or current.group_ids == frozenset(request.group_ids or ()))
        and ("expire_at" not in fields or _same_expiry(current.expiry, request.expire_at))
        and ("traffic_limit" not in fields or current.traffic_limit == (request.traffic_limit or None))
        and ("device_limit" not in fields or current.device_limit == request.device_limit)
        and ("enabled" not in fields or request.enabled is None or current.enabled == request.enabled)
    )


def plan_policy(current: PolicySnapshot, request: PolicyUpdate) -> bool:
    """Return whether the request advances policy rather than replaying a revision."""
    if not current.visible_for_entitlement:
        raise PolicyRejected(PolicyRejection.hidden)
    if request.revision < current.revision:
        raise PolicyRejected(PolicyRejection.stale)
    if "group_ids" in request.fields and request.group_ids is None:
        raise PolicyRejected(PolicyRejection.null_groups)
    if request.revision == current.revision:
        if not _matches(current, request):
            raise PolicyRejected(PolicyRejection.conflict)
        return False
    return True


def requested_enabled(current: PolicySnapshot, request: PolicyUpdate) -> bool | None:
    if request.enabled is False or (request.enabled is True and not current.enabled):
        return request.enabled
    return None
