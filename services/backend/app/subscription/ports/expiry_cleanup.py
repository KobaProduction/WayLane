from typing import Protocol
from uuid import UUID

from app.subscription.domain.expiry_cleanup import ExpiryCandidate


class ExpiryDeletionStore[Receipt](Protocol):
    async def candidates(self, include_limited_users: bool) -> list[ExpiryCandidate]: ...

    async def snapshot(self, subscription_ids: list[UUID]) -> list[Receipt]: ...

    async def commit_deletion(self, subscription_ids: list[UUID]) -> None: ...
