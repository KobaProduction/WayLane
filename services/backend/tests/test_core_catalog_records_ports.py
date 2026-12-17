"""Exercise catalog lifecycle and node assignment inventory without backend drivers."""

import asyncio
from unittest.mock import create_autospec, sentinel

import pytest

from app.core_catalog_records.application import SavedCatalog, inventory
from app.core_catalog_records.domain import (
    DeleteOutcome,
    Metadata,
    NodeCapture,
    RecordConflict,
    RecordDetail,
    RecordNotFound,
)
from app.core_catalog_records.ports import CatalogAssignments, CatalogRecords

INFO: Metadata = {
    "id": "test-profile", "name": "Profile", "revision": 8, "native_summary": {},
    "created_at": None, "updated_at": None,
}


def _catalog(store):
    return SavedCatalog(store, str.strip)


def test_rename_and_copy_send_the_operator_revision_and_never_repeat_the_write():
    async def exercise():
        store = create_autospec(CatalogRecords, instance=True)
        catalog = _catalog(store)
        store.rename.return_value = True
        assert await catalog.rename("profile", 8, "  Renamed  ") == {
            "id": "profile", "name": "Renamed", "revision": 9,
        }
        store.rename.assert_awaited_once_with("profile", 8, "Renamed")
        store.copy.return_value = None
        with pytest.raises(RecordConflict, match="changed or was removed"):
            await catalog.copy("profile", 7, "Slightly stale")
        store.copy.assert_awaited_once_with("profile", 7, "Slightly stale")
        store.rename.return_value = False
        with pytest.raises(RecordConflict, match="changed or was removed"):
            await catalog.rename("profile", 8, "Lost race")
        assert store.rename.await_count == 2

    asyncio.run(exercise())


@pytest.mark.parametrize("outcome,detail", [
    (DeleteOutcome.ASSIGNED, "assigned to a Node"),
    (DeleteOutcome.CHANGED, "changed or was removed"),
    (DeleteOutcome.DELETED, None),
])
def test_delete_delegates_the_assignment_and_revision_check_atomically(outcome, detail):
    async def exercise():
        store = create_autospec(CatalogRecords, instance=True)
        store.remove_unassigned.return_value = outcome
        catalog = _catalog(store)
        if detail is None:
            await catalog.delete("profile", 8)
        else:
            with pytest.raises(RecordConflict, match=detail):
                await catalog.delete("profile", 8)
        store.remove_unassigned.assert_awaited_once_with("profile", 8)
        assert len(store.method_calls) == 1

    asyncio.run(exercise())


@pytest.mark.parametrize("profile", [
    None,
    NodeCapture("pending", 8, 8, True, sentinel.sealed),
    NodeCapture("applied", 8, 7, True, sentinel.sealed),
    NodeCapture("applied", 8, 8, False, sentinel.sealed),
])
def test_capture_does_not_store_an_unconfirmed_or_missing_native_snapshot(profile):
    async def exercise():
        store = create_autospec(CatalogRecords, instance=True)
        store.capture_candidate.return_value = profile
        with pytest.raises(RecordConflict, match="applied native BlazeCore profile"):
            await _catalog(store).capture("node", "Known profile")
        store.save_capture.assert_not_awaited()

    asyncio.run(exercise())


def test_capture_success_transfers_the_opaque_snapshot_but_returns_public_metadata():
    async def exercise():
        store = create_autospec(CatalogRecords, instance=True)
        store.capture_candidate.return_value = NodeCapture("applied", 8, 8, True, sentinel.sealed)
        store.save_capture.return_value = INFO
        assert await _catalog(store).capture("node", " Profile ") == INFO
        store.save_capture.assert_awaited_once_with("Profile", sentinel.sealed)

    asyncio.run(exercise())


def test_inventory_checks_document_before_listing_and_only_modern_includes_rollback():
    async def exercise():
        store = create_autospec(CatalogAssignments, instance=True)
        _items = [{"node_uuid": "A"}, {"node_uuid": "B"}]
        store.assigned_nodes.return_value = _items
        store.read_metadata.return_value = None
        with pytest.raises(RecordNotFound, match="was not found"):
            await inventory(store, "profile")
        store.assigned_nodes.assert_not_awaited()
        store.read_metadata.return_value = RecordDetail(INFO, modern=False)
        assert await inventory(store, "profile") == {"items": _items, "count": 2}
        store.assigned_nodes.assert_awaited_once_with("profile", modern=False)
        store.rollback_revisions.assert_not_awaited()
        store.eligible_and_blocked.assert_not_awaited()
        store.read_metadata.return_value = RecordDetail(INFO, modern=True)
        store.rollback_revisions.return_value = {"A": 5, "unrelated": 8}
        store.eligible_and_blocked.return_value = ([{"node_uuid": "C"}], [{"node_uuid": "D", "reason": "staleNode"}])
        assert await inventory(store, "profile") == {
            "items": [{"node_uuid": "A", "rollback_revision": 5}, {"node_uuid": "B", "rollback_revision": None}],
            "count": 2, "targets": [{"node_uuid": "C"}], "blocked": [{"node_uuid": "D", "reason": "staleNode"}],
        }
        assert _items == [{"node_uuid": "A"}, {"node_uuid": "B"}]

    asyncio.run(exercise())
