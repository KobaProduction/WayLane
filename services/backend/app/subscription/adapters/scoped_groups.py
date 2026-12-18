"""Use the same scoped group resolution from every subscription write entry point."""

from collections.abc import Awaitable, Callable, Sequence

from app.db.models import Group
from app.models.admin import AdminDetails
from app.operation.permissions import apply_group_access
from app.subscription.application.group_selection import select_subscription_groups


async def read_scoped_groups(
    ids: Sequence[int] | None, admin: AdminDetails | None, *,
    existing: set[int] | list[int] | None = None,
    load: Callable[[list[int]], Awaitable[list[Group]]],
) -> list[Group]:
    return await select_subscription_groups(
        list(ids or ()),
        allowed=lambda selected: apply_group_access(admin, selected) if admin is not None else None,
        existing=existing,
        load=load,
    )
