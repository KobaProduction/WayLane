"""Drive protected binding preflight and CAS mutations through in-memory ports."""

import asyncio
from unittest.mock import create_autospec, sentinel

import pytest

from app.core_catalog_bindings.application import attach, detach, preview_attach
from app.core_catalog_bindings.domain import (
    AttachedBinding,
    AttachRequest,
    BindingConflict,
    ExpandedBlock,
    Placement,
    SavedDocument,
)
from app.core_catalog_bindings.ports import PresetWriting

CONFIG = "fixture-core"
BLOCK = "fixture-block"
POINTER = "/inbounds/example/protocol"
IDENTITY = "protected-slot-identity"
REQUEST = AttachRequest(CONFIG, 2, BLOCK, 3, "replace", "/0/protocol")


def fake():
    store = create_autospec(PresetWriting, instance=True)
    store.load_document.return_value = SavedDocument(2, sentinel.saved_document)
    store.source.return_value = [{"name": "example"}]
    store.canonical_pointer.return_value = POINTER
    store.target_identity.return_value = IDENTITY
    store.attached.return_value = []
    store.expand.return_value = ExpandedBlock("literal", "Safe preset label", "blazecore", 3, sentinel.private_material)
    store.bind.return_value = True
    store.unbind.return_value = True
    return store


def actions(store):
    return [invocation[0] for invocation in store.method_calls]


def test_preview_is_read_only_normalizes_target_and_never_renders_expanded_material():
    async def exercise():
        store = fake()
        result = await preview_attach(store, REQUEST)
        assert result == {
            "config_id": CONFIG, "core_revision": 2, "block_id": BLOCK, "block_revision": 3,
            "block_name": "Safe preset label", "kind": "literal", "engine": "blazecore",
            "added_entries": [], "insertion_mode": "replace", "target_pointer": POINTER,
            "runtime_state": "not_queued", "requires_manual_node_apply": True,
        }
        store.expand.assert_awaited_once_with(REQUEST, Placement("replace", POINTER, IDENTITY), [{"name": "example"}])
        assert actions(store) == [
            "assert_target", "load_document", "source", "canonical_pointer", "attached", "source",
            "target_identity", "expand", "validate",
        ]
        assert "private_material" not in repr(result)
        store.lock_for_write.assert_not_awaited()
        store.bind.assert_not_awaited()
        store.unbind.assert_not_awaited()

    asyncio.run(exercise())


@pytest.mark.parametrize("binding,detail", [
    (AttachedBinding(BLOCK, None, sentinel.known), "already attached"),
    (AttachedBinding("different-block", POINTER, sentinel.known), "already contains"),
])
def test_duplicate_binding_or_target_rejected_before_touching_protected_block(binding, detail):
    async def exercise():
        store = fake()
        store.attached.return_value = [binding]
        with pytest.raises(BindingConflict, match=detail):
            await preview_attach(store, REQUEST)
        store.expand.assert_not_awaited()
        store.validate.assert_not_awaited()

    asyncio.run(exercise())


@pytest.mark.parametrize("pin", [True, False])
def test_attach_locks_then_validates_then_rechecks_pointer_before_one_cas(pin):
    async def exercise():
        store = fake()
        assert (await attach(store, REQUEST, pin=pin))["core_revision"] == 3
        assert actions(store)[0] == "lock_for_write"
        assert actions(store)[-4:] == ["load_document", "source", "target_identity", "bind"]
        assert actions(store).index("validate") < actions(store).index("bind")
        store.bind.assert_awaited_once_with(REQUEST, Placement("replace", POINTER, IDENTITY), 3 if pin else None)

    asyncio.run(exercise())


def test_failed_writer_and_detach_do_not_retry_or_claim_an_application():
    async def exercise():
        store = fake()
        store.bind.return_value = False
        with pytest.raises(BindingConflict, match="revision changed during preset attachment"):
            await attach(store, REQUEST, pin=True)
        assert store.bind.await_count == 1
        detached = fake()
        assert await detach(detached, CONFIG, 2, BLOCK) == {
            "config_id": CONFIG, "revision": 3, "runtime_state": "not_queued", "requires_manual_node_apply": True,
        }
        assert actions(detached) == ["lock_for_write", "load_document", "source", "unbind"]
        stale = fake()
        stale.load_document.return_value = SavedDocument(5, sentinel.saved_document)
        with pytest.raises(BindingConflict, match="changed"):
            await detach(stale, CONFIG, 2, BLOCK)
        stale.unbind.assert_not_awaited()

    asyncio.run(exercise())
