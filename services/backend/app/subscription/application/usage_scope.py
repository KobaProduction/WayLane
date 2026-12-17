"""Resolve the admin-name query scope without depending on admin ORM or HTTP."""

from collections.abc import Awaitable, Callable


class UsageFilterForbidden(Exception):
    pass


class UnknownUsageAdmin(Exception):
    pass


async def usage_admins(
    requested: list[str] | None, *, actor: str, all_subscriptions: bool,
    may_read_admins: Callable[[], bool], admin_exists: Callable[[str], Awaitable[bool]],
) -> list[str] | None:
    if not requested:
        return None if all_subscriptions else [actor]
    distinct = list(dict.fromkeys(requested))
    if all_subscriptions or all(username == actor for username in distinct):
        return distinct
    if not may_read_admins():
        raise UsageFilterForbidden
    for username in distinct:
        if username != actor and not await admin_exists(username):
            raise UnknownUsageAdmin
    return distinct
