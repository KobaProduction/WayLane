"""Restore history uses an archive-first policy and keeps protected drafts on the server."""

import asyncio
from unittest.mock import call, create_autospec

import pytest

from app.core_editor_history.application import restore_version, select_blaze_draft_source, version_draft
from app.core_editor_history.domain import ActiveBlaze, HistoryDocument, RestoreConflict, RevisionUnavailable
from app.core_editor_history.ports import DraftSource, RestoreTarget

BLAZE_ID = "c57a8b26-07aa-4073-98b4-74381c8bb92d"


def test_history_draft_protects_blaze_graph_without_changing_xray_draft():
    async def exercise():
        reader = create_autospec(RestoreTarget, instance=True)
        archive = {"name": "earlier", "graph": "protected-fixture", "extra": False}
        reader.snapshot.return_value = archive
        assert await version_draft(reader, HistoryDocument("blazecore", BLAZE_ID), 4) == {"name": "earlier"}
        assert await version_draft(reader, HistoryDocument("xray", "18"), 3) is archive
        assert reader.mock_calls == [call.snapshot("blazecore:" + BLAZE_ID, 4), call.snapshot("xray:18", 3)]

    asyncio.run(exercise())


def test_restore_never_parses_id_or_checks_current_targets_before_the_archive_exists():
    async def exercise():
        target = create_autospec(RestoreTarget, instance=True)
        document = HistoryDocument("xray", "bad-id")
        target.snapshot.return_value = None
        with pytest.raises(RevisionUnavailable, match="Revision unavailable"):
            await restore_version(target, document, 1, 2)
        assert target.mock_calls == [call.snapshot("xray:bad-id", 1)]
        target.reset_mock()
        target.snapshot.return_value = {"name": "found"}
        with pytest.raises(ValueError):
            await restore_version(target, document, 1, 2)
        assert target.mock_calls == [call.snapshot("xray:bad-id", 1)]

    asyncio.run(exercise())


def test_xray_restore_only_writes_a_current_xray_using_existing_cas_path():
    async def exercise():
        target = create_autospec(RestoreTarget, instance=True)
        document = HistoryDocument("xray", "18")
        archive = {"name": "restored"}
        target.snapshot.return_value = archive
        target.is_xray.return_value = False
        with pytest.raises(RestoreConflict, match="Only existing Xray"):
            await restore_version(target, document, 1, 5)
        assert target.mock_calls == [call.snapshot("xray:18", 1), call.is_xray(18)]
        target.reset_mock()
        target.is_xray.return_value = True
        target.restore_xray.return_value = 6
        assert await restore_version(target, document, 1, 5) == 6
        assert target.mock_calls == [
            call.snapshot("xray:18", 1), call.is_xray(18), call.restore_xray(18, 5, archive),
        ]

    asyncio.run(exercise())


def test_blaze_restore_looks_up_original_archive_key_before_normalizing_target_and_rejects_stale():
    async def exercise():
        target = create_autospec(RestoreTarget, instance=True)
        document = HistoryDocument("blazecore", BLAZE_ID.upper())
        archive = {"name": "restored", "graph": "protected-fixture"}
        target.snapshot.return_value = archive
        record = {"payload": "opaque"}
        target.active_blaze.return_value = ActiveBlaze(5, record)
        with pytest.raises(RestoreConflict, match="Configuration changed"):
            await restore_version(target, document, 1, 4)
        assert target.mock_calls == [call.snapshot(document.key(), 1), call.active_blaze(BLAZE_ID)]
        target.reset_mock()
        target.restore_blaze.return_value = 6
        assert await restore_version(target, document, 1, 5) == 6
        assert target.mock_calls == [
            call.snapshot(document.key(), 1), call.active_blaze(BLAZE_ID), call.restore_blaze(record, archive),
        ]

    asyncio.run(exercise())


def test_initial_draft_source_is_exclusive_first_and_modern_import_is_new_empty_only():
    async def exercise():
        reader = create_autospec(DraftSource, instance=True)
        restore = {"operation": "restore_document", "revision": 8}
        imported = {"operation": "import_document", "document": {"version": 1}}
        normal = {"operation": "rename_object"}
        original = [{"name": "current"}]
        assert await select_blaze_draft_source(reader, BLAZE_ID, original, [normal]) is original
        for changes in ([normal, restore], [restore, imported]):
            with pytest.raises(ValueError, match="one initial"):
                await select_blaze_draft_source(reader, BLAZE_ID, original, changes)
        with pytest.raises(ValueError, match="new configuration"):
            await select_blaze_draft_source(reader, "new", original, [imported])
        reader.snapshot.assert_not_awaited()
        reader.imported.assert_not_called()
        reader.imported.return_value = [{"name": "import"}]
        assert await select_blaze_draft_source(reader, "new", [], [imported, normal]) == [{"name": "import"}]
        reader.snapshot.return_value = None
        with pytest.raises(RevisionUnavailable, match="Archived version"):
            await select_blaze_draft_source(reader, BLAZE_ID, original, [restore, normal])
        reader.snapshot.assert_awaited_once_with("blazecore:" + BLAZE_ID, 8)
        reader.archived.assert_not_called()
        reader.snapshot.return_value = {"graph": "protected"}
        reader.archived.return_value = [{"name": "restored"}]
        assert await select_blaze_draft_source(reader, BLAZE_ID, original, [restore]) == [{"name": "restored"}]
        reader.archived.assert_called_once_with({"graph": "protected"})

    asyncio.run(exercise())
