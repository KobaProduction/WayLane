from unittest.mock import Mock, call

import pytest

from app.host_catalog.application import HostStatusChanges
from app.host_catalog.domain import EmptyHostSelection, HostChange, HostEnabledState, HostMissing
from app.host_catalog.ports import HostStatusStore, HostWriteEffects


@pytest.mark.asyncio
@pytest.mark.parametrize("ids,error", [([], EmptyHostSelection), ([1, 2], HostMissing)])
async def test_host_missing_or_empty_status_selection_never_writes(ids, error):
    store = Mock(spec=HostStatusStore)
    effects = Mock(spec=HostWriteEffects)
    store.selected_states.return_value = [HostEnabledState(1, False)]
    with pytest.raises(error):
        await HostStatusChanges(store, effects).set_disabled(ids, is_disabled=True)

    assert store.mock_calls == ([call.selected_states(ids)] if ids else [])
    assert effects.mock_calls == []


@pytest.mark.asyncio
@pytest.mark.parametrize("is_disabled,change", [(True, HostChange.DISABLED), (False, HostChange.ENABLED)])
@pytest.mark.parametrize("failed_commit", [False, True])
async def test_host_status_commits_before_runtime_and_only_announces_changed_hosts(is_disabled, change, failed_commit):
    trace = Mock()
    store = Mock(spec=HostStatusStore)
    effects = Mock(spec=HostWriteEffects)
    trace.attach_mock(store, "store")
    trace.attach_mock(effects, "effects")
    store.selected_states.return_value = [HostEnabledState(1, is_disabled), HostEnabledState(2, not is_disabled)]

    if failed_commit:
        store.commit.side_effect = RuntimeError("commit failed")
        with pytest.raises(RuntimeError, match="commit failed"):
            await HostStatusChanges(store, effects).set_disabled([1, 2], is_disabled=is_disabled)
    else:
        assert await HostStatusChanges(store, effects).set_disabled([1, 2], is_disabled=is_disabled) == [2]

    expected = [
        call.store.selected_states([1, 2]),
        call.store.stage_disabled([2], is_disabled),
        call.store.commit(),
    ]
    if not failed_commit:
        expected += [
            call.store.refresh_rows([2]),
            call.effects.refresh_cache(change, [2]),
            call.effects.announce(change, [2]),
        ]
    assert trace.mock_calls == expected


@pytest.mark.asyncio
async def test_host_idempotent_status_does_not_invalidate_cache_or_announce():
    store = Mock(spec=HostStatusStore)
    effects = Mock(spec=HostWriteEffects)
    store.selected_states.return_value = [HostEnabledState(1, False)]

    assert await HostStatusChanges(store, effects).set_disabled([1], is_disabled=False) == []

    assert store.mock_calls == [
        call.selected_states([1]),
        call.stage_disabled([], False),
        call.commit(),
        call.refresh_rows([]),
    ]
    assert effects.mock_calls == []
