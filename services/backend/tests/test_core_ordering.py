from unittest.mock import Mock, call

import pytest

from app.core_ordering.application import CoreOrdering
from app.core_ordering.domain import CoreOrderPosition, reuse_requested_slots
from app.core_ordering.ports import CoreOrderStore


def test_permutation_preserves_existing_tied_slots_without_renumbering():
    slots = [CoreOrderPosition(2, 55), CoreOrderPosition(4, 10), CoreOrderPosition(9, 55)]

    assert reuse_requested_slots([9, 2, 4], slots) == {9: 10, 2: 55, 4: 55}
    assert reuse_requested_slots([9, 2, 7], slots) is None


@pytest.mark.asyncio
async def test_core_order_locks_reads_writes_and_commits_in_order():
    store = Mock(spec=CoreOrderStore)
    store.lock.return_value = [1, 3]
    store.current_positions.return_value = [CoreOrderPosition(1, 7), CoreOrderPosition(3, 60)]

    assert await CoreOrdering(store).reorder([3, 1])

    assert store.mock_calls == [
        call.lock([3, 1]),
        call.current_positions([3, 1]),
        call.set_positions({3: 7, 1: 60}),
        call.commit(),
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize("requested,locked", [([3, 1], [1]), ([3, 3], [3]), ([3, 1], [1, 2])])
async def test_core_order_bad_lock_membership_has_no_read_write_or_commit(requested, locked):
    store = Mock(spec=CoreOrderStore)
    store.lock.return_value = locked

    assert not await CoreOrdering(store).reorder(requested)
    assert store.mock_calls == [call.lock(requested)]


@pytest.mark.asyncio
async def test_core_order_bad_slot_membership_has_no_write_or_commit():
    store = Mock(spec=CoreOrderStore)
    store.lock.return_value = [1, 3]
    store.current_positions.return_value = [CoreOrderPosition(1, 7), CoreOrderPosition(2, 60)]

    assert not await CoreOrdering(store).reorder([3, 1])
    assert store.mock_calls == [call.lock([3, 1]), call.current_positions([3, 1])]
