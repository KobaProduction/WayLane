"""Verify the public workspace projection and ordered draft planning independently."""

import asyncio
from unittest.mock import Mock, create_autospec, sentinel

import pytest

from app.core_catalog_bindings.application import list_saved_bindings, plan_draft_bindings
from app.core_catalog_bindings.domain import (
    AttachedBinding,
    BindingConflict,
    BindingListing,
    CandidateListing,
    ExpandedBlock,
    Placement,
    SavedDocument,
)
from app.core_catalog_bindings.ports import PresetDraftPlanning

_CORE = "catalog"
_POINTER = "/inbounds/fixture/protocol"
_ENTRIES = [{"name": "fixture"}]
_SAVED = SavedDocument(4, sentinel.record)
_ORIGINAL = AttachedBinding("first", _POINTER, sentinel.prior)
_KEEP = AttachedBinding("keep", None, sentinel.keep)
_RENAMED = AttachedBinding("first", _POINTER, sentinel.restaged)


def fake():
    store = create_autospec(PresetDraftPlanning, instance=True)
    store.load_document.return_value = _SAVED
    store.source.return_value = _ENTRIES
    store.attached.return_value = [_ORIGINAL, _KEEP]
    store.draft_attached.return_value = [_ORIGINAL, _KEEP]
    store.binding_listing.side_effect = lambda row: BindingListing(
        row.block_id, "visible", "native.listener", "blazecore", 2, 3,
        "replace" if row.pointer else "append", row.pointer,
    )
    store.candidates.return_value = [
        CandidateListing("first", "first", "native.listener", "blazecore", 3, lambda: "object"),
        CandidateListing("wg", "WG", "literal", "wg", 2, lambda: "unknown"),
        CandidateListing("unknown", "Unknown", "new-kind", "any", 1, lambda: "array"),
    ]
    store.public_targets.return_value = [{"slots": [{"field": "wg.key", "pointer": "/inbounds/local/protocol/key"}]}]
    store.native_append_kinds.return_value = {"native.listener"}
    store.canonical_pointer.return_value = _POINTER
    store.target_identity.return_value = "expected-identity"
    store.expand.return_value = ExpandedBlock("literal", "Updated preset", "blazecore", 3, sentinel.private_material)
    store.planned_attachment.return_value = _RENAMED
    return store


def test_public_choices_show_safe_kinds_shapes_and_distinct_engine_compatibilities():
    async def exercise():
        store = fake()
        result = await list_saved_bindings(store, _CORE)
        assert result["revision"] == 4 and result["config_id"] == _CORE
        assert [(row["block_id"], row["stale"]) for row in result["bindings"]] == [("first", True), ("keep", True)]
        cards = {row["id"]: row for row in result["candidates"]}
        assert cards["first"]["reason"] == "already_bound" and not cards["first"]["compatible"]
        assert cards["wg"]["reason"] == "engine_mismatch" and cards["wg"]["overlay_compatible"]
        assert cards["unknown"]["reason"] == "unsupported_kind" and cards["unknown"]["overlay_compatible"]
        assert cards["unknown"]["value_shape"] == "array"
        assert not any(word in repr(result) for word in ("sentinel", "ciphertext", "target_identity"))
        store.expand.assert_not_awaited()
        store.validate_draft.assert_not_awaited()

    asyncio.run(exercise())


def test_workspace_does_not_evaluate_candidate_material_shape_before_source_admission():
    async def exercise():
        store = fake()
        describe = Mock(return_value="object")
        store.candidates.return_value = [CandidateListing("b", "Block", "native.listener", "any", 1, describe)]
        store.source.side_effect = BindingConflict("Unsupported profile")
        with pytest.raises(BindingConflict, match="Unsupported profile"):
            await list_saved_bindings(store, _CORE)
        describe.assert_not_called()

    asyncio.run(exercise())


def test_ordered_detach_then_reattach_validates_whole_draft_once_and_keeps_old_binding_detached():
    async def exercise():
        store = fake()
        detach = {"operation": "preset_binding_detach", "block_id": "first"}
        attach = {
            "operation": "preset_binding_attach", "block_id": "first", "insertion_mode": "replace",
            "expected_block_revision": 3, "target_pointer": "/0/protocol", "pin": True,
        }
        plan = await plan_draft_bindings(store, _CORE, _SAVED, _ENTRIES, [detach, attach])
        store.validate_draft.assert_awaited_once_with(_SAVED, _ENTRIES, [_KEEP, _RENAMED])
        assert plan.retained == [_KEEP]
        assert [x["operation"] for x in plan.normalized] == ["preset_binding_detach", "preset_binding_attach"]
        assert plan.normalized[1] == {
            **detach, "operation": "preset_binding_attach", "pinned_revision": 3, "insertion_mode": "replace",
            "target_pointer": _POINTER, "target_identity": "expected-identity",
        }
        assert plan.preview["block_name"] == "Updated preset"
        assert "engine" not in plan.preview and "target_identity" not in plan.preview and "material" not in plan.preview
        assert plan.workspace["bindings"][1]["block_id"] == "first"
        store.planned_attachment.assert_called_once_with(
            "first", store.expand.return_value, Placement("replace", _POINTER, "expected-identity"), 3,
        )

    asyncio.run(exercise())


def test_missing_detach_fails_before_expansion_and_empty_draft_does_not_compile():
    async def exercise():
        store = fake()
        with pytest.raises(BindingConflict, match="not attached"):
            await plan_draft_bindings(
                store, _CORE, _SAVED, _ENTRIES, [{"operation": "preset_binding_detach", "block_id": "unknown"}],
            )
        store.expand.assert_not_awaited()
        store.validate_draft.assert_not_awaited()
        empty = await plan_draft_bindings(store, _CORE, _SAVED, _ENTRIES, [])
        assert empty.preview is None and empty.normalized == [] and empty.retained == [_ORIGINAL, _KEEP]
        store.validate_draft.assert_not_awaited()

    asyncio.run(exercise())
