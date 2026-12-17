"""Use the current generation-bound eligible group, not stale transport state."""

from datetime import datetime

from .domain import MAX_GRANTS, grant_projection
from .ports import GrantCandidates


async def build_grants(store: GrantCandidates, node: str, generation: int, now: datetime,
                       protocols: set[str] | None) -> list[dict]:
    group = await store.bound_group(node, generation)
    if group is None:
        return []
    return grant_projection(await store.eligible(group, now, MAX_GRANTS + 1), now, protocols)
