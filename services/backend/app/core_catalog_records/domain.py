"""Saved record identities and the preconditions for copying a Node snapshot."""

from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime
from enum import StrEnum
from typing import Literal, NotRequired, TypedDict

type NamePolicy = Callable[[str], str]


class Metadata(TypedDict):
    id: str
    name: str
    revision: int
    native_summary: dict
    created_at: datetime | None
    updated_at: datetime | None
    editor_format: NotRequired[Literal["json-v1", "unsupported"]]


class RecordChange(TypedDict):
    id: str
    name: str
    revision: int


@dataclass(frozen=True)
class RecordDetail:
    summary: Metadata
    modern: bool


@dataclass(frozen=True)
class NodeCapture[Snapshot]:
    status: str
    revision: int
    applied_revision: int | None
    has_native_snapshot: bool
    sealed: Snapshot = field(repr=False)

    def is_capturable(self) -> bool:
        return self.status == "applied" and self.revision == self.applied_revision and self.has_native_snapshot


type AssignmentBlockReason = Literal[
    "runtimeRecovery", "uncertain", "legacyProfile", "updateNode",
    "staleNode", "unsupportedRuntime", "applyRevisionQueued",
]


def assignment_block_reason(
    *, last_error: str | None, profile_generation: int | None, generation: int, profile_status: str | None,
    has_legacy_profile: Callable[[], bool], supports_native_editor: Callable[[], bool],
    supports_runtime: Callable[[], bool],
) -> AssignmentBlockReason | None:
    """Return the first operator-visible blocker for an already settled candidate."""
    if last_error == "profile_recovery_required":
        return "runtimeRecovery"
    if last_error == "profile_uncertain":
        return "uncertain"
    if has_legacy_profile():
        return "legacyProfile"
    if not supports_native_editor():
        return "updateNode"
    if profile_generation not in (None, generation):
        return "staleNode"
    if not supports_runtime():
        return "unsupportedRuntime"
    if profile_status == "pending":
        return "applyRevisionQueued"
    return None


class DeleteOutcome(StrEnum):
    DELETED = "deleted"
    CHANGED = "changed"
    ASSIGNED = "assigned"


class RecordNotFound(ValueError):
    """The requested saved configuration does not exist."""


class RecordConflict(ValueError):
    """An expected ownership, runtime state or revision precondition failed."""
