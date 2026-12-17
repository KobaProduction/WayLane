"""Current bound-group eligibility view; never persist or publish projected grant credentials."""

from datetime import datetime
from typing import Protocol

from .domain import GrantCandidate


class GrantCandidates(Protocol):
    async def bound_group(self, node: str, generation: int) -> int | None: ...
    async def eligible(self, group: int, now: datetime, limit: int) -> list[GrantCandidate]: ...
