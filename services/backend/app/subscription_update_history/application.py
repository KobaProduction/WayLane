from collections.abc import Awaitable, Callable
from dataclasses import dataclass

from .domain import SubscriptionUpdateRecord
from .ports import UpdateBuffer, UpdateHistoryWriter, UpdateRetentionStore


@dataclass(frozen=True)
class BufferAdmission:
    should_flush: bool
    dropped: int


class PendingUpdates:
    """FIFO admissions and bounded recovery; synchronization belongs to the adapter."""

    def __init__(self) -> None:
        self.records: list[SubscriptionUpdateRecord] = []

    def admit(self, record: SubscriptionUpdateRecord, *, threshold: int, capacity: int) -> BufferAdmission:
        before = len(self.records)
        self.records.append(record)
        dropped = self._trim(capacity)
        return BufferAdmission(before < threshold <= len(self.records), dropped)

    def take(self, batch_size: int) -> list[SubscriptionUpdateRecord]:
        batch = self.records[:batch_size]
        del self.records[:batch_size]
        return batch

    def restore(self, batch: list[SubscriptionUpdateRecord], *, capacity: int) -> None:
        self.records[0:0] = batch
        self._trim(capacity)

    def _trim(self, capacity: int) -> int:
        overflow = max(len(self.records) - capacity, 0)
        if overflow:
            del self.records[:overflow]
        return overflow


async def drain_updates(
    buffer: UpdateBuffer,
    history: UpdateHistoryWriter,
    *,
    batch_size: Callable[[], int],
    capacity: Callable[[], int],
    report_failure: Callable[[int], None],
) -> int:
    async with buffer.serialize_drain():
        written = 0
        while batch := await buffer.take(batch_size()):
            try:
                written += await history.write_surviving(batch)
            except Exception:
                await buffer.restore(batch, capacity=capacity())
                report_failure(len(batch))
                raise
        return written


async def prune_subscription_history(
    flush: Callable[[], Awaitable[int]], history: UpdateRetentionStore, *, limit: Callable[[], int]
) -> int:
    await flush()
    return await history.prune_beyond(limit())
