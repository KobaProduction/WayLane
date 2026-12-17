"""Read, restore, or use a saved revision without dispatching to any Node."""

from uuid import UUID

from .domain import HistoryDocument, RestoreConflict, RevisionUnavailable
from .ports import DraftSource, RestoreTarget, VersionReader


async def version_list(reader: VersionReader, document: HistoryDocument) -> list[dict]:
    return await reader.versions(document.key())


async def _snapshot(reader: VersionReader, document: HistoryDocument, revision: int) -> dict:
    archived = await reader.snapshot(document.key(), revision)
    if not archived:
        raise RevisionUnavailable("Revision unavailable")
    return archived


async def version_draft(reader: VersionReader, document: HistoryDocument, revision: int) -> dict:
    archived = await _snapshot(reader, document, revision)
    if document.engine == "blazecore":
        # A protected graph is only resolved in the server-side draft preview.
        return {"name": archived["name"]}
    return archived


async def restore_version[Payload](
    target: RestoreTarget[Payload], document: HistoryDocument, revision: int, expected_revision: int,
) -> int:
    archived = await _snapshot(target, document, revision)
    if document.engine == "xray":
        core_id = int(document.identifier)
        if not await target.is_xray(core_id):
            raise RestoreConflict("Only existing Xray documents can be restored here")
        return await target.restore_xray(core_id, expected_revision, archived)
    active = await target.active_blaze(str(UUID(document.identifier)))
    if not active or active.revision != expected_revision:
        raise RestoreConflict("Configuration changed")
    return await target.restore_blaze(active.recorded, archived)


async def select_blaze_draft_source(
    reader: DraftSource, config_id: str, original: list[dict], changes: list[dict] | None,
) -> list[dict]:
    sources = [change for change in changes or [] if change["operation"] in {"restore_document", "import_document"}]
    if not sources:
        return original
    if len(sources) != 1 or not changes or changes[0] is not sources[0]:
        raise ValueError("Choose one initial draft source")
    source = sources[0]
    if source["operation"] == "import_document":
        if config_id != "new" or original:
            raise ValueError("Import requires a new configuration")
        return reader.imported(source["document"])
    archived = await reader.snapshot(HistoryDocument("blazecore", config_id).key(), source["revision"])
    if not archived:
        raise RevisionUnavailable("Archived version unavailable")
    return reader.archived(archived)
