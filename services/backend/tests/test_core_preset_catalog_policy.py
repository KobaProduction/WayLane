from unittest.mock import Mock, call

import pytest

from app.core_preset_management.application import CorePresetCatalog
from app.core_preset_management.domain import (
    PresetCore,
    PresetHasReferences,
    PresetInUseByNode,
    PresetNameConflict,
    PresetReference,
    PresetRevision,
    PresetRevisionConflict,
    PresetTargetInvalid,
)
from app.core_preset_management.ports import CorePresetCatalogStore


@pytest.mark.asyncio
async def test_create_checks_material_before_rejecting_blank_name_without_write():
    store = Mock(spec=CorePresetCatalogStore)

    with pytest.raises(PresetTargetInvalid, match="Preset name cannot be blank"):
        await CorePresetCatalog(store).create(" ", "routing")

    assert store.mock_calls == [call.compile_material("routing")]


@pytest.mark.asyncio
async def test_stale_rename_rolls_back_without_accessing_or_replacing_material():
    store = Mock(spec=CorePresetCatalogStore)
    store.rename.return_value = False
    store.exists.return_value = True

    with pytest.raises(PresetRevisionConflict, match="reload before renaming"):
        await CorePresetCatalog(store).rename("preset", " new ", 5)

    assert store.mock_calls == [call.rename("preset", "new", 5), call.rollback(), call.exists("preset")]


@pytest.mark.asyncio
async def test_attached_preset_delete_checks_reference_and_never_mutates():
    store = Mock(spec=CorePresetCatalogStore)
    store.lock_revision.return_value = PresetRevision("reality", 1)
    store.has_reference.return_value = True

    with pytest.raises(PresetHasReferences, match="attached to a core"):
        await CorePresetCatalog(store).delete("preset")

    assert store.mock_calls == [call.begin(), call.lock_revision("preset"), call.has_reference("preset")]


@pytest.mark.asyncio
async def test_replace_fences_assigned_core_before_planning_or_saving():
    store = Mock(spec=CorePresetCatalogStore)
    store.lock_revision.return_value = PresetRevision("reality", 2)
    store.references.return_value = [PresetReference(3, "one"), PresetReference(2, "two"), PresetReference(3, "three")]
    store.has_persisted_assignment.return_value = True

    with pytest.raises(PresetInUseByNode):
        await CorePresetCatalog(store).replace("preset", "new", "reality", 2)

    assert store.mock_calls == [
        call.begin(),
        call.lock_revision("preset"),
        call.compile_material("reality"),
        call.references("preset"),
        call.lock_core_target(2),
        call.lock_core_target(3),
        call.references("preset", lock=True),
        call.has_persisted_assignment([2, 3]),
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize("conflict", [False, True])
async def test_replace_prepares_each_reference_then_publishes_only_after_commit(conflict):
    store = Mock(spec=CorePresetCatalogStore)
    store.lock_revision.return_value = PresetRevision("vless", 2)
    references = [PresetReference(7, "one"), PresetReference(7, "two")]
    store.references.return_value = references
    store.lock_core_target.return_value = PresetCore(7, "xray")
    store.has_persisted_assignment.return_value = False
    store.compile_material.return_value = {"encryption": "public"}
    service = CorePresetCatalog(store)

    if conflict:
        store.commit_unique.side_effect = PresetNameConflict("Preset name already exists within kind")
        with pytest.raises(PresetNameConflict):
            await service.replace("preset", "new", "vless", 2)
    else:
        result = await service.replace("preset", "new", "vless", 2)
        assert result.affected_core_ids == [7]
        assert result.requires_node_apply
        assert result.data == {"encryption": "public"}

    expected = [
        call.begin(),
        call.lock_revision("preset"),
        call.compile_material("vless"),
        call.references("preset"),
        call.lock_core_target(7),
        call.references("preset", lock=True),
        call.has_persisted_assignment([7]),
        call.prepare_replacement("preset", "vless", references[0]),
        call.prepare_replacement("preset", "vless", references[1]),
        call.replace("preset", "new"),
        call.stage_replacement_projections(),
        call.commit_unique(),
    ]
    expected.append(call.rollback() if conflict else call.refresh_replaced_cores())
    assert store.mock_calls == expected
