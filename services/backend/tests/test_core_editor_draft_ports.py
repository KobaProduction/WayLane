"""Draft invariants without a database, renderer, native backend or running node."""

import asyncio
from dataclasses import replace

import pytest

from app.core_editor_draft.application import preview, save
from app.core_editor_draft.domain import Draft, DraftConflict, DraftRevision


class Reader:
    def __init__(self):
        self.row = DraftRevision("p", "Profile", 1, {}, {"protected": "hidden-fixture"})
        self.loads = []
        self.projections = []

    async def load(self, config_id):
        self.loads.append(config_id)
        return self.row if config_id == "p" else None

    def entries(self, row):
        return row.snapshot.get("entries", [])

    async def source(self, original, draft):
        return original

    def transform(self, original, draft):
        self.projections.append(draft.config_id)
        return [*original, *(draft.inbound_changes or [])]

    async def renamed(self, row, changes):
        return replace(row, snapshot={**row.snapshot, "entries": ["renamed"]}, has_renamed_bindings=True)

    async def bindings(self, row, updated, changes):
        return {"normalized": list(changes), "retained": []}

    async def presentation(self, row, original, updated, bindings, draft):
        return {"before": original, "after": updated, "revision": draft.revision}


class Writer:
    def __init__(self):
        self.events = []

    async def lock(self):
        self.events.append("lock")

    def name(self, value):
        return value.strip()

    async def create(self, name):
        self.events.append(("create", name))
        return {"id": "p", "name": name, "revision": 1}

    async def finish_empty(self):
        self.events.append("commit")

    async def rename(self, row, revision, name):
        self.events.append(("rename", row.id, revision, name))
        return True

    async def save(self, row, entries, name, skip_archive, bindings):
        self.events.append(("save", row.id, entries, name, skip_archive, bindings))
        return {"id": row.id, "revision": row.revision + 1}


def test_mutation_and_storage_inputs_hide_private_values_in_repr():
    assert "hidden-fixture" not in repr(Reader().row)
    assert "hidden-fixture" not in repr(Draft("p", 1, inbound_changes=[{"password": "hidden-fixture"}]))


def test_read_only_preview_preserves_original_during_object_rename():
    result = asyncio.run(preview(Reader(), Draft("p", 1, entry_changes=[{"operation": "rename_object"}])))
    assert result == {"before": [], "after": ["renamed"], "revision": 1}


@pytest.mark.parametrize("operation", ["preview", "save"])
def test_stale_draft_rejected_before_render_or_write(operation):
    reader, writer, draft = Reader(), Writer(), Draft("p", 2)
    with pytest.raises(DraftConflict, match="reload editor"):
        asyncio.run(preview(reader, draft) if operation == "preview" else save(reader, writer, draft))
    assert reader.projections == []
    assert writer.events == []


def test_identical_contents_noop_and_rename_only_preserve_revision_rules():
    reader, writer = Reader(), Writer()
    unchanged = asyncio.run(save(reader, writer, Draft("p", 1)))
    assert unchanged == {"id": "p", "name": "Profile", "revision": 1, "unchanged": True}
    assert not writer.events
    renamed = asyncio.run(save(reader, writer, Draft("p", 1, name=" New ")))
    assert renamed == {"id": "p", "name": "New", "revision": 2, "native_summary": {}}
    assert writer.events == [("rename", "p", 1, "New")]


def test_empty_new_draft_commits_created_row_without_rewriting():
    reader, writer = Reader(), Writer()
    result = asyncio.run(save(reader, writer, Draft("new", 1, name=" New ")))
    assert result == {"id": "p", "name": "New", "revision": 1}
    assert reader.loads == ["p"] and reader.projections == ["new"]
    assert writer.events == ["lock", ("create", "New"), "commit"]


def test_new_draft_with_content_compiles_once_against_virtual_projection_and_skips_archive():
    reader, writer = Reader(), Writer()
    doc = [{"name": "example"}]
    changes = [{"operation": "bind"}]
    result = asyncio.run(save(reader, writer, Draft("new", 1, name="New", inbound_changes=doc,
                                                    preset_binding_changes=changes)))
    assert result == {"id": "p", "revision": 2}
    assert reader.loads == ["p"] and reader.projections == ["new"]
    assert writer.events == ["lock", ("create", "New"),
                             ("save", "p", doc, "New", True, {"normalized": changes, "retained": []})]
