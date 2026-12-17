"""Plan a generation-fenced public link change without handling token material."""

from dataclasses import dataclass
from uuid import UUID


@dataclass(frozen=True)
class LinkVersion:
    generation: int
    public_uuid: UUID


@dataclass(frozen=True)
class LinkEdit:
    version: LinkVersion
    retain_previous: bool
    has_explicit_alias: bool


class LinkRotated(Exception):
    pass


class InvalidRetainedLink(Exception):
    pass


def should_change_uuid(current: LinkVersion, draft: LinkEdit) -> bool:
    if current.generation != draft.version.generation:
        raise LinkRotated
    changing = current.public_uuid != draft.version.public_uuid
    if draft.retain_previous and (not changing or draft.has_explicit_alias):
        raise InvalidRetainedLink
    return changing
