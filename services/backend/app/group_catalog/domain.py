from dataclasses import dataclass, field
from enum import StrEnum
from uuid import UUID


@dataclass(frozen=True, slots=True)
class GroupEntry:
    id: int
    name: str
    is_disabled: bool


@dataclass(frozen=True, slots=True)
class GroupSelection[Snapshot]:
    entry: GroupEntry
    recorded: Snapshot = field(repr=False)


@dataclass(frozen=True, slots=True)
class GroupDraft:
    name: str
    inbound_tags: list[str] | None
    is_disabled: bool


@dataclass(frozen=True, slots=True)
class GroupDetails:
    id: int
    name: str
    inbound_tags: list[str]
    is_disabled: bool
    total_subscriptions: int


class GroupCountScope(StrEnum):
    all = "all"
    own = "own"
    unavailable = "unavailable"


@dataclass(frozen=True, slots=True)
class GroupMemberScope:
    scope: GroupCountScope
    owner_id: int | None = None

    def __post_init__(self) -> None:
        if (self.scope is GroupCountScope.own) != (self.owner_id is not None):
            raise ValueError("Own membership scope requires exactly one owner")


@dataclass(frozen=True, slots=True)
class GroupMemberPage:
    subscription_ids: tuple[UUID, ...]
    total: int


class GroupMissing(Exception):
    """The selected group does not exist or is not visible to the caller."""


class GroupAssigned(Exception):
    """A selected group still has a protected subscription assignment."""


class GroupAllocationError(Exception):
    """WireGuard allocations could not be rebuilt."""
