from unittest.mock import Mock, call

import pytest

from app.core_preset_management.application import CorePresetBindings
from app.core_preset_management.domain import (
    BindingRequest,
    PresetBinding,
    PresetBindingConflict,
    PresetCore,
    PresetInUseByNode,
    PresetTargetInvalid,
    PublicBinding,
)
from app.core_preset_management.ports import CorePresetBindingStore


@pytest.mark.asyncio
async def test_bound_node_vetoes_preset_change_before_projection_or_write():
    store = Mock(spec=CorePresetBindingStore)
    store.lock_preset_kind.return_value = "reality"
    store.has_persisted_assignment.return_value = True
    service = CorePresetBindings(store)

    with pytest.raises(PresetInUseByNode, match="assigned to an autonomous Node"):
        await service.bind(BindingRequest(7, "preset", "tag"))
    assert store.mock_calls == [
        call.begin(), call.lock_preset_kind("preset"), call.lock_core_target(7), call.has_persisted_assignment([7]),
    ]
    store.reset_mock()

    with pytest.raises(PresetInUseByNode, match="assigned to an autonomous Node"):
        await service.make_reality_manual(7, "tag")
    assert store.mock_calls == [call.begin(), call.lock_core_target(7), call.has_persisted_assignment([7])]


@pytest.mark.asyncio
async def test_wrong_kind_tag_locks_before_veto_and_never_writes():
    store = Mock(spec=CorePresetBindingStore)
    store.lock_preset_kind.return_value = "routing"
    store.has_persisted_assignment.return_value = False

    with pytest.raises(PresetTargetInvalid, match="__routing__"):
        await CorePresetBindings(store).bind(BindingRequest(7, "preset", "inbound"))
    assert store.mock_calls == [
        call.begin(), call.lock_preset_kind("preset"), call.lock_core_target(7), call.has_persisted_assignment([7]),
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize("conflict", [False, True])
async def test_rebinding_reuses_slot_and_refreshes_only_after_successful_commit(conflict):
    store = Mock(spec=CorePresetBindingStore)
    store.lock_preset_kind.return_value = "vless"
    store.has_persisted_assignment.return_value = False
    store.lock_core_target.return_value = PresetCore(7, "xray")
    store.lookup_binding.return_value = PresetBinding("slot", "old")
    request = BindingRequest(7, "new", "inbound")
    service = CorePresetBindings(store)
    if conflict:
        store.commit_binding.side_effect = PresetBindingConflict("Concurrent binding modification")
        with pytest.raises(PresetBindingConflict):
            await service.bind(request)
    else:
        assert await service.bind(request) == PublicBinding("slot", 7, "new", "inbound", "vless")

    calls = [
        call.begin(),
        call.lock_preset_kind("new"),
        call.lock_core_target(7),
        call.has_persisted_assignment([7]),
        call.prepare_binding("vless", request),
        call.lookup_binding(7, "vless", "inbound"),
        call.change_binding("slot", "new"),
        call.stage_core_projection(),
        call.commit_binding(),
    ]
    calls.append(call.rollback() if conflict else call.refresh_core())
    assert store.mock_calls == calls


@pytest.mark.asyncio
async def test_manual_replacement_rejection_leaves_managed_binding_in_place():
    store = Mock(spec=CorePresetBindingStore)
    store.has_persisted_assignment.return_value = False
    store.lock_core_target.return_value = PresetCore(7, "xray")
    binding = PresetBinding("slot", "preset")
    store.lookup_binding.return_value = binding
    store.prepare_manual_reality.side_effect = PresetTargetInvalid("REALITY preset reference mismatch")

    with pytest.raises(PresetTargetInvalid, match="reference mismatch"):
        await CorePresetBindings(store).make_reality_manual(7, "inbound")

    assert store.mock_calls == [
        call.begin(),
        call.lock_core_target(7),
        call.has_persisted_assignment([7]),
        call.lookup_binding(7, "reality", "inbound"),
        call.prepare_manual_reality("inbound", binding),
    ]
