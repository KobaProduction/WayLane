"""Use the current generation-bound eligible group, not stale transport state."""

from dataclasses import dataclass
from datetime import datetime

from .domain import MAX_GRANTS, GrantProjection, checked_grant_projection
from .ports import GrantCandidates

RENEW_SECONDS = 30
RETRY_SECONDS = 5


@dataclass(frozen=True, slots=True)
class BlazeSyncKey:
    generation: int
    epoch: str
    digest: str


@dataclass(frozen=True, slots=True)
class BlazeSyncAttempt:
    key: BlazeSyncKey
    revision: str
    sent_at: float
    sync_id: str | None
    expiries: tuple[int, ...] = ()

    def needs_refresh(self, key: BlazeSyncKey, expiries: tuple[int, ...],
                      receipt: str | None, now: float) -> bool:
        """Changes and shortened leases bypass both the retry and renewal delays."""
        if self.key != key or len(expiries) != len(self.expiries):
            return True
        if any(new < old for new, old in zip(expiries, self.expiries, strict=True)):
            return True
        if self.sync_id is None or receipt != self.sync_id:
            return now - self.sent_at >= RETRY_SECONDS
        return bool(expiries) and now - self.sent_at >= RENEW_SECONDS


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
