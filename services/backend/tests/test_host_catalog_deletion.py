from unittest.mock import AsyncMock, call

import pytest

from app.host_catalog.application import HostDeletion
from app.host_catalog.domain import EmptyHostSelection, HostChange, HostEntry, HostMissing, HostStillReferenced
from app.host_catalog.ports import HostDeletionStore, HostWriteEffects


@pytest.mark.asyncio
@pytest.mark.parametrize("ids,error", [([], EmptyHostSelection), ([1, 2], HostMissing)])
async def test_host_invalid_selection_never_deletes(ids, error):
    store = AsyncMock(spec=HostDeletionStore)
    store.selected.return_value = [HostEntry(1, "selected", None)]

    with pytest.raises(error):
        await HostDeletion(store, AsyncMock(spec=HostWriteEffects)).delete_selected(ids)

    assert store.mock_calls == ([call.selected(ids)] if ids else [])


@pytest.mark.asyncio
async def test_host_delete_rejects_live_xhttp_parent_before_balancer_lookup():
    store = AsyncMock(spec=HostDeletionStore)
    parent = HostEntry(2, "parent", 1)
    child = HostEntry(1, "download", None)
    store.one.return_value = child
    store.survivors.return_value = [parent]

    with pytest.raises(HostStillReferenced, match='the xHTTP download host of "parent"'):
        await HostDeletion(store, AsyncMock(spec=HostWriteEffects)).delete_one(1)

    assert store.mock_calls == [call.one(1), call.survivors({1})]


@pytest.mark.asyncio
@pytest.mark.parametrize("referenced", [False, True])
async def test_host_joint_delete_permitted_only_without_balancer(referenced):
    store = AsyncMock(spec=HostDeletionStore)
    parent = HostEntry(2, "parent", 1)
    child = HostEntry(1, "download", None)
    store.selected.return_value = [child, parent]
    store.survivors.return_value = []
    store.balancer_names.return_value = ["Virtual host"] if referenced else []
    effects = AsyncMock(spec=HostWriteEffects)
    command = HostDeletion(store, effects)

    if referenced:
        with pytest.raises(HostStillReferenced, match="Xray balancer: Virtual host"):
            await command.delete_selected([2, 1])
    else:
        assert await command.delete_selected([2, 1]) == [child, parent]

    expected = [call.selected([2, 1]), call.survivors({1, 2}), call.balancer_names({1, 2})]
    assert store.mock_calls == (expected if referenced else [*expected, call.delete_many([1, 2])])
    expected_effects = [
        call.announce(HostChange.REMOVED, [1]),
        call.refresh_cache(HostChange.REMOVED, [1]),
        call.announce(HostChange.REMOVED, [2]),
        call.refresh_cache(HostChange.REMOVED, [2]),
    ]
    assert effects.mock_calls == ([] if referenced else expected_effects)
