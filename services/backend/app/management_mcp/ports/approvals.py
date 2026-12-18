"""Storage and fenced editor ports for the operator-owned transaction."""

from typing import Protocol
from uuid import UUID

from ..domain.approvals import Receipt, Review, State


class ApprovalStore(Protocol):
    async def lock(self, proposal_id: UUID) -> Receipt | None: ...
    async def finish(self, review: Review, state: State, operator: str,
                     now: int, revision: int | None = None) -> None: ...


class ReviewedEditor(Protocol):
    async def save(self, review: Review) -> int | None: ...
