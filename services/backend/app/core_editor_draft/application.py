"""Sequence preview, source-revision checks, no-op/rename paths and a single protected draft save."""

from .domain import Draft, DraftConflict, check_revision, rename_result, unchanged
from .ports import DraftReader, DraftWriter


async def preview(reader: DraftReader, draft: Draft):
    row = await reader.load(draft.config_id)
    check_revision(row, draft, "previewing")
    before = row
    if draft.renames_objects:
        row = await reader.renamed(row, draft.entry_changes)
    original = reader.entries(row)
    updated = await reader.updated(original, draft)
    bindings = await reader.bindings(row, updated, draft.preset_binding_changes or [])
    base = reader.entries(before) if before is not row else original
    return await reader.presentation(row, base, updated, bindings, draft)


async def save(reader: DraftReader, writer: DraftWriter, draft: Draft):
    if draft.preset_binding_changes or draft.creating:
        await writer.lock()
    created = await writer.create(writer.name(draft.name or "")) if draft.creating else None
    row = await reader.load(created["id"] if created is not None else draft.config_id)
    check_revision(row, draft, "saving")
    original = reader.entries(row)
    if draft.renames_objects:
        row = await reader.renamed(row, draft.entry_changes)
        original = reader.entries(row)
    updated = await reader.updated(original, draft)
    name = writer.name(draft.name) if draft.name is not None else None
    bindings_changed = bool(draft.preset_binding_changes) or "renamed_bindings" in row
    if updated != original or bindings_changed:
        binding = await reader.bindings(row, updated, draft.preset_binding_changes or []) if bindings_changed else None
        return await writer.save(row, updated, name, draft.creating, binding)
    if created is not None:
        await writer.finish_empty()
        return created
    if name is not None and name != row["name"]:
        if not await writer.rename(row, draft.revision, name):
            raise DraftConflict("Saved configuration changed; reload editor before saving")
        return rename_result(row, name, draft.revision)
    return unchanged(row, draft.revision)
