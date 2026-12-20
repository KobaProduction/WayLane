"""Plan a generation-fenced public link change without handling token material."""

from dataclasses import dataclass
from uuid import UUID


@dataclass(frozen=True)
class LinkVersion:
    generation: int
    public_uuid: UUID
    revision: int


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
    if current != draft.version:
        raise LinkRotated
    if draft.retain_previous and draft.has_explicit_alias:
        raise InvalidRetainedLink
    return draft.retain_previous
