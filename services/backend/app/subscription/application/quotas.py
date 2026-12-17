"""Check a locked operator quota before validating values or allowing a write."""

from collections.abc import Awaitable, Callable
from datetime import datetime

from app.subscription.domain.write_limits import LimitViolation, RoleLimits, WriteDraft, validate_limits


async def enforce_write_limits(
    draft: WriteDraft, limits: RoleLimits, *, check_count: bool, locked_count: Callable[[], Awaitable[int]],
    to_time: Callable[[int | datetime], datetime], clock: Callable[[], datetime], reference: datetime | None,
) -> None:
    if check_count and limits.max_users is not None and await locked_count() >= limits.max_users:
        raise LimitViolation("subscriptions", "capacity", limits.max_users)
    validate_limits(draft, limits, to_time=to_time, clock=clock, reference=reference)
