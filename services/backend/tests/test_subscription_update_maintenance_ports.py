from datetime import UTC, datetime
from unittest.mock import AsyncMock, Mock
from uuid import uuid4

import pytest

from app.subscription_update_history.application import PendingUpdates, drain_updates, prune_subscription_history
from app.subscription_update_history.domain import FieldBounds, bounded_update


def _record(name, *, ip=None, hwid=None):
    return bounded_update(uuid4(), name, ip, hwid, datetime.now(UTC), FieldBounds(8, 3, 5))


def test_history_buffer_keeps_newest_after_overflow_and_after_a_failed_batch_is_restored():
    buffer = PendingUpdates()
    first, second, third = _record("first"), _record("second"), _record("third", ip="abcdef", hwid="abcdefgh")
    assert not buffer.admit(first, threshold=2, capacity=2).should_flush
    assert buffer.admit(second, threshold=2, capacity=2).should_flush
    removed = buffer.take(1)
    assert removed == [first]
    assert buffer.admit(third, threshold=2, capacity=2).should_flush
    assert (third.ip, third.hwid) == ("abc", "abcde")
    buffer.restore(removed, capacity=2)
    assert buffer.take(10) == [second, third]


@pytest.mark.asyncio
async def test_drain_requeues_only_the_failed_batch_without_counting_it_as_committed():
    order = []
    first, second = _record("first"), _record("second")

    class Serial:
        async def __aenter__(self):
            order.append("lock")

        async def __aexit__(self, *_exc):
            order.append("unlock")

    class Buffer:
        async def take(self, _batch_size):
            return [first] if order == ["lock"] else [second]

        def serialize_drain(self):
            return Serial()

        async def restore(self, batch, *, capacity):
            assert batch == [second] and capacity == 32
            order.append("restore")

    async def write(batch):
        order.append(batch[0].user_agent)
        if batch == [second]:
            raise RuntimeError("fixture commit failure")
        return 1

    report = Mock()
    writer = Mock(write_surviving=AsyncMock(side_effect=write))
    with pytest.raises(RuntimeError, match="fixture commit failure"):
        await drain_updates(Buffer(), writer, batch_size=lambda: 1, capacity=lambda: 32, report_failure=report)
    report.assert_called_once_with(1)
    assert order == ["lock", "first", "second", "restore", "unlock"]


@pytest.mark.asyncio
async def test_retention_flushes_before_delete_and_never_prunes_after_a_failed_flush():
    history = Mock(prune_beyond=AsyncMock(return_value=4))
    limit = Mock(return_value=2)
    flush = AsyncMock(side_effect=RuntimeError("fixture drain failure"))
    with pytest.raises(RuntimeError, match="fixture drain failure"):
        await prune_subscription_history(flush, history, limit=limit)
    history.prune_beyond.assert_not_called()
    limit.assert_not_called()
    flush.side_effect = None
    assert await prune_subscription_history(flush, history, limit=limit) == 4
    history.prune_beyond.assert_awaited_once_with(2)
