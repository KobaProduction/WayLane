from unittest.mock import Mock, call

import pytest

from app.host_catalog.application import HostBalancerChanges
from app.host_catalog.domain import (
    HostBalancerConflict,
    HostBalancerDetails,
    HostBalancerDraft,
    HostBalancerMembersMissing,
    HostBalancerMissing,
    normalize_balancer_name,
)
from app.host_catalog.ports import HostBalancerStore


def _draft() -> HostBalancerDraft:
    return HostBalancerDraft("entry", (5, 2), "leastPing", 60, True, False)


@pytest.mark.parametrize(
    ("name", "ids", "error"),
    [(" ", [1, 2], "blank"), ("Name", [1, 1], "unique"), ("Name", [1, 0], "positive")],
)
def test_balancer_rejects_invalid_name_and_members(name, ids, error):
    with pytest.raises(ValueError, match=error):
        normalize_balancer_name(name, ids)


@pytest.mark.asyncio
async def test_balancer_checks_members_before_storage_and_preserves_member_order():
    trace = Mock()
    store = Mock(spec=HostBalancerStore)
    cache = Mock()
    trace.attach_mock(store, "store")
    trace.attach_mock(cache, "invalidate")
    store.existing_hosts.return_value = {2, 5}
    store.insert.return_value = 9
    draft = _draft()

    assert await HostBalancerChanges(store, cache).create(draft) == HostBalancerDetails(9, draft)
    assert trace.mock_calls == [call.store.existing_hosts((5, 2)), call.store.insert(draft),
                                call.store.commit(), call.invalidate()]


@pytest.mark.asyncio
@pytest.mark.parametrize("operation", ["create", "update"])
async def test_balancer_refuses_missing_members_before_any_write(operation):
    store = Mock(spec=HostBalancerStore)
    cache = Mock()
    store.existing_hosts.return_value = {5}
    service = HostBalancerChanges(store, cache)
    arguments = (_draft(),) if operation == "create" else (5, _draft())

    with pytest.raises(HostBalancerMembersMissing):
        await getattr(service, operation)(*arguments)
    assert store.mock_calls == [call.existing_hosts((5, 2))]
    cache.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize("operation", ["update", "delete"])
async def test_balancer_missing_mutation_rolls_back_without_invalidating(operation):
    store = Mock(spec=HostBalancerStore)
    cache = Mock()
    store.existing_hosts.return_value = {5, 2}
    store.update.return_value = False
    store.delete.return_value = False
    service = HostBalancerChanges(store, cache)
    arguments = (9, _draft()) if operation == "update" else (9,)

    with pytest.raises(HostBalancerMissing):
        await getattr(service, operation)(*arguments)
    store.rollback.assert_awaited_once()
    store.commit.assert_not_awaited()
    cache.assert_not_called()


@pytest.mark.asyncio
async def test_balancer_unique_conflict_at_commit_rolls_back_without_invalidating():
    store = Mock(spec=HostBalancerStore)
    cache = Mock()
    store.existing_hosts.return_value = {5, 2}
    store.update.return_value = True
    store.commit.side_effect = HostBalancerConflict
    service = HostBalancerChanges(store, cache)

    with pytest.raises(HostBalancerConflict):
        await service.update(9, _draft())
    store.rollback.assert_awaited_once()
    cache.assert_not_called()
