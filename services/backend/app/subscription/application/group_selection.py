"""Authorize subscription group selection before the adapter loads visible rows."""

from collections.abc import Awaitable, Callable, Iterable, Sequence
from typing import Protocol


class GroupSelectionHidden(Exception):
    pass


class GroupIdentity(Protocol):
    @property
    def id(self) -> int: ...


async def select_subscription_groups[Group: GroupIdentity](
    requested: Sequence[int], *,
    allowed: Callable[[list[int]], Sequence[int] | None],
    existing: Iterable[int] | None,
    load: Callable[[list[int]], Awaitable[Sequence[Group]]],
) -> list[Group]:
    if not requested:
        return []
    unique = list(dict.fromkeys(requested))
    allowed_ids = allowed(unique)
    if allowed_ids is not None:
        permitted = set(allowed_ids) | set(existing or ())
        if any(group_id not in permitted for group_id in unique):
            raise GroupSelectionHidden
    groups = await load(unique)
    by_id = {group.id: group for group in groups}
    if any(group_id not in by_id for group_id in unique):
        raise GroupSelectionHidden
    return [by_id[group_id] for group_id in requested]
