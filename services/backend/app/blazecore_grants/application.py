"""Use the current generation-bound eligible group, not stale transport state."""

from dataclasses import dataclass
from datetime import datetime

from .domain import MAX_GRANTS, GrantProjection, checked_grant_projection
from .ports import GrantCandidates


async def build_grants(store: GrantCandidates, node: str, generation: int, now: datetime,
                       protocols: set[str] | None) -> list[dict]:
    return (await build_checked_grants(store, node, generation, now, protocols)).projection.grants


@dataclass(frozen=True)
class BoundGrantProjection:
    group_id: int | None
    projection: GrantProjection


async def build_checked_grants(store: GrantCandidates, node: str, generation: int, now: datetime,
                               protocols: set[str] | None) -> BoundGrantProjection:
    group = await store.bound_group(node, generation)
    if group is None:
        return BoundGrantProjection(None, GrantProjection([]))
    rows = await store.eligible(group, now, MAX_GRANTS + 1)
    return BoundGrantProjection(group, checked_grant_projection(rows, now, protocols))
