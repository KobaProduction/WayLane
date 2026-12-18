"""Least-privilege suggestions. A review fingerprint is never a bearer approval."""

import hashlib
import json
from dataclasses import dataclass
from typing import Literal
from uuid import UUID

DRAFT_TTL_SECONDS = 120
CoreGraceMode = Literal["default", "explicit"]

class StageConflict(ValueError):
    """No currently valid revision/target pair can be staged."""


@dataclass(frozen=True)
class GraceChange:
    config_id: UUID
    expected_revision: int
    seconds: int | None

    def __post_init__(self):
        if type(self.expected_revision) is not int or self.expected_revision < 1:
            raise StageConflict("Expected a positive saved revision")
        if self.seconds is not None and (type(self.seconds) is not int or not 0 <= self.seconds <= 86400):
            raise StageConflict("Expected null or an integer from 0 to 86400")


@dataclass(frozen=True)
class AssignmentChange:
    config_id: UUID
    node_uuid: UUID
    expected_revision: int
    expected_generation: int
    expected_profile_revision: int

    def __post_init__(self):
        revisions = (self.expected_revision, self.expected_generation, self.expected_profile_revision)
        if any(type(value) is not int for value in revisions) or any(
            value < minimum for value, minimum in zip(revisions, (1, 1, 0), strict=True)
        ):
            raise StageConflict("Expected positive configuration revision and generation, and nonnegative profile revision")


@dataclass(frozen=True)
class GraceValue:
    mode: CoreGraceMode
    seconds: int

    def __post_init__(self):
        if self.mode not in ("default", "explicit") or type(self.seconds) is not int or not 0 <= self.seconds <= 86400:
            raise StageConflict("Current editor setting is not supported")


@dataclass(frozen=True)
class AssignmentDiff:
    current_config: Literal["unassigned", "same_config", "another_config"]
    current_config_revision: int | None


@dataclass(frozen=True, slots=True)
class AssignmentProfile:
    status: str
    revision: int
    applied_revision: int | None
    config_id: str | None
    config_revision: int | None

    def diff(self, config_id: UUID) -> AssignmentDiff:
        if self.status != "applied" or self.applied_revision != self.revision:
            raise StageConflict("Node profile is not settled")
        if self.config_id == str(config_id):
            return AssignmentDiff("same_config", self.config_revision)
        return AssignmentDiff("another_config" if self.config_id else "unassigned", None)


@dataclass(frozen=True, slots=True)
class AssignmentFacts:
    config_revision: int | None
    generation: int | None
    target_profile_revision: int | None
    active: AssignmentProfile | None

    def require_revisions(self, request: AssignmentChange) -> None:
        if self.config_revision != request.expected_revision:
            raise StageConflict("Saved configuration changed or is unavailable")
        if self.generation != request.expected_generation:
            raise StageConflict("Node generation changed or the Node cannot perform a checked swap")
        if self.target_profile_revision != request.expected_profile_revision:
            raise StageConflict("Node profile revision changed")
        if (self.active is None) != (request.expected_profile_revision == 0):
            raise StageConflict("Node profile is not settled")

    def diff(self, config_id: UUID) -> AssignmentDiff:
        return self.active.diff(config_id) if self.active else AssignmentDiff("unassigned", None)


def review_fingerprint(actor: tuple[str, str, str], review: dict) -> str:
    """Bind the unprivileged handoff identity and scope to exact redacted review content."""
    document = json.dumps(("waylane-mcp-stage-v1", actor, review), sort_keys=True, separators=(",", ":"), allow_nan=False)
    return hashlib.sha256(document.encode()).hexdigest()


def review_metadata(now: int, config_id: UUID, revision: int) -> dict:
    return {"state": "proposal_only", "persisted": False, "applied": False, "approval_granted": False,
            "config_id": str(config_id), "engine": "blazecore", "expected_revision": revision,
            "expires_at_unix": now + DRAFT_TTL_SECONDS}
