"""Subscription account activation resolves conflicting conditions in provider order."""

from datetime import UTC, datetime


def enabled_status(
    *, now: datetime, expires: datetime | None, quota: int | None, used: int, hold_seconds: int | None,
) -> str:
    if expires is not None and expires.replace(tzinfo=UTC) <= now:
        return "expired"
    if quota is not None and quota > 0 and used >= quota:
        return "limited"
    if hold_seconds is not None:
        return "on_hold"
    return "active"
