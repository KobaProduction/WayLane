from contextlib import AbstractAsyncContextManager
from typing import Protocol

from .domain import SubscriptionUpdateRecord


class UpdateBuffer(Protocol):
    def serialize_drain(self) -> AbstractAsyncContextManager[None]: ...

    async def take(self, batch_size: int) -> list[SubscriptionUpdateRecord]: ...

    async def restore(self, batch: list[SubscriptionUpdateRecord], *, capacity: int) -> None: ...


class UpdateHistoryWriter(Protocol):
    async def write_surviving(self, batch: list[SubscriptionUpdateRecord]) -> int: ...


class UpdateRetentionStore(Protocol):
    async def prune_beyond(self, limit: int) -> int: ...
