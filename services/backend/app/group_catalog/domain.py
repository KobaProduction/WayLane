from dataclasses import dataclass


@dataclass(frozen=True, slots=True)
class GroupEntry:
    id: int
    name: str
    is_disabled: bool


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


class GroupMissing(Exception):
    """The selected group does not exist or is not visible to the caller."""


class GroupAssigned(Exception):
    """A selected group still has a protected subscription assignment."""


class GroupAllocationError(Exception):
    """WireGuard allocations could not be rebuilt."""
