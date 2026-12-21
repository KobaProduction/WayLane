"""Sequence preview, source-revision checks, no-op/rename paths and a single protected draft save."""

from dataclasses import dataclass
from typing import Literal

from .domain import (
    Draft,
    DraftConflict,
    DraftCreated,
    DraftRevision,
    DraftWriteReceipt,
    check_revision,
    rename_result,
    unchanged,
)
from .ports import DraftReader, DraftWriter


@dataclass(frozen=True, slots=True)
class PreparedPreview[Snapshot]:
    document: DraftRevision[Snapshot]
    original: list
    updated: list
    bindings: dict


@dataclass(frozen=True, slots=True)
class ReloadGraceSetting:
    mode: Literal["default", "explicit", "unsupported"]
    seconds: int | None


def reload_grace_draft(config_id: str, expected_revision: int, seconds: int | None) -> Draft:
    return Draft(config_id, expected_revision, entry_changes=[{"operation": "reload_grace", "seconds": seconds}])


def _step_bindings(step: Draft, available: int, previous: int) -> int:
    if step.renames_objects or any(item["operation"] in {"restore_document", "import_document"}
                                   for item in step.entry_changes or []):
        raise ValueError("Select the source and rename objects before editing JSON")
    if step.source_document is None:
        return previous
    count = available if step.binding_count is None else step.binding_count
    if not previous <= count <= available:
        raise ValueError("Invalid preset binding sequence")
    return count


async def _updated[Snapshot](
    reader: DraftReader[Snapshot], document: DraftRevision[Snapshot], original: list, draft: Draft,
) -> list:
    entries = await reader.source(original, draft)
    changes = draft.preset_binding_changes or []
    previous = 0
    references = None
    for step in draft.json_steps:
        count = _step_bindings(step, len(changes), previous)
        entries = reader.transform(entries, step)
        if step.source_document is not None:
            if references is None or count != previous:
                references = await reader.references(document, entries, changes[:count])
            entries = reader.apply_source(entries, step.source_document, references)
        previous = count
    return reader.transform(entries, draft)


async def prepare_preview[Snapshot](reader: DraftReader[Snapshot], draft: Draft) -> PreparedPreview[Snapshot]:
    document = check_revision(await reader.load(draft.config_id), draft, "previewing")
    before = document
    if draft.renames_objects:
        document = await reader.renamed(document, draft.entry_changes)
    original = reader.entries(document)
    updated = await _updated(reader, document, original, draft)
    bindings = await reader.bindings(document, updated, draft.preset_binding_changes or [])
    base = reader.entries(before) if before is not document else original
    return PreparedPreview(document, base, updated, bindings)


async def preview[Snapshot](reader: DraftReader[Snapshot], draft: Draft) -> dict:
    prepared = await prepare_preview(reader, draft)
    return await reader.presentation(prepared.document, prepared.original, prepared.updated, prepared.bindings, draft)


async def save[Snapshot](
    reader: DraftReader[Snapshot], writer: DraftWriter[Snapshot], draft: Draft,
) -> DraftWriteReceipt:
    if draft.preset_binding_changes or draft.creating:
        await writer.lock()
    created = await writer.create(writer.name(draft.name or "")) if draft.creating else None
    config_id = created["id"] if created is not None else draft.config_id
    document, original = await _load_save_entries(reader, draft, config_id)
    updated = await _updated(reader, document, original, draft)
    name = writer.name(draft.name) if draft.name is not None else None
    bindings_changed = bool(draft.preset_binding_changes) or document.has_renamed_bindings
    if updated != original or bindings_changed:
        binding = await reader.bindings(document, updated, draft.preset_binding_changes or []) if bindings_changed else None
        return await writer.save(document, updated, name, draft.creating, binding)
    return await _finish_unchanged_draft(writer, draft, document, name, created)


async def _load_save_entries[Snapshot](reader: DraftReader[Snapshot], draft: Draft, config_id: str):
    document = check_revision(await reader.load(config_id), draft, "saving")
    original = reader.entries(document)
    if draft.renames_objects:
        document = check_revision(await reader.renamed(document, draft.entry_changes), draft, "saving")
        original = reader.entries(document)
    return document, original


async def _finish_unchanged_draft[Snapshot](
    writer: DraftWriter[Snapshot], draft: Draft, document: DraftRevision[Snapshot], name: str | None,
    created: DraftCreated | None,
) -> DraftWriteReceipt:
    if created is not None:
        await writer.finish_empty()
        return created
    if name is not None and name != document.name:
        if not await writer.rename(document, draft.revision, name):
            raise DraftConflict("Saved configuration changed; reload editor before saving")
        return rename_result(document, name, draft.revision)
    return unchanged(document, draft.revision)
