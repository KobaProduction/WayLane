"""Read-only ports for bounded MCP proposals; writing and approval intentionally absent."""

from typing import Protocol

from ..domain.changes import AssignmentChange, AssignmentFacts, GraceChange, GraceValue


class OfflineAssignmentCandidate(Protocol):
    @property
    def facts(self) -> AssignmentFacts: ...

    def is_modern_document(self) -> bool: ...

    async def validate(self, expected_profile_revision: int) -> None: ...


class ChangePreview(Protocol):
    async def grace(self, request: GraceChange) -> tuple[GraceValue, GraceValue]: ...
    async def assignment_candidate(self, request: AssignmentChange) -> OfflineAssignmentCandidate: ...
