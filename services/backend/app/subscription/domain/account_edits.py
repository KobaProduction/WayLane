"""Expiry and quota status consequences of an administrative subscription patch."""

from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime


@dataclass(frozen=True)
class ExpiryEdit:
    expiry: datetime | None
    status: str
    reset_reminder: bool


def expiry_edit(
    status: str, requested: datetime | int | None, *, entering_hold: bool,
    clock: Callable[[], datetime],
) -> ExpiryEdit | None:
    if entering_hold:
        return ExpiryEdit(None, status, True)
    if requested == 0:
        return ExpiryEdit(None, "active" if status == "expired" else status, True)
    if requested is None:
        return None
    if status not in {"active", "expired"}:
        return ExpiryEdit(requested, status, False)
    active = not requested or requested.replace(tzinfo=UTC) > clock()
    return ExpiryEdit(requested, "active" if active else "expired", active)


@dataclass(frozen=True)
class QuotaEdit:
    limit: int | None
    status: str
    reset_reminder: bool


def quota_edit(status: str, requested: int, used: Callable[[], int]) -> QuotaEdit:
    limit = requested or None
    if status in {"expired", "disabled"}:
        return QuotaEdit(limit, status, False)
    if not limit or used() < limit:
        return QuotaEdit(limit, "on_hold" if status == "on_hold" else "active", True)
    return QuotaEdit(limit, "limited", False)
