"""Translate catalog ports to the existing revision-fenced SQL repository."""

from collections.abc import Mapping
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core_configs_catalog.adapters import repository
from app.core_configs_catalog.adapters.document import is_document_source
from app.core_configs_catalog.domain import configuration_name
from app.db.models import blazecore_saved_configs, core_editor_history as history
from app.tls_material.domain import TlsPresetError

from .application import SavedCatalog
from .domain import (
    CatalogFormatUnavailable,
    CatalogPage,
    CatalogPageQuery,
    DeleteOutcome,
    EditorFormat,
    Metadata,
    NodeCapture,
    RecordConflict,
    RecordDetail,
    catalog_match,
)


def _metadata(row: Mapping[str, Any]) -> Metadata:
    return {
        "id": row["id"], "name": row["name"], "revision": row["revision"], "native_summary": row["native_summary"],
        "created_at": row["created_at"], "updated_at": row["updated_at"],
    }


def _is_modern(ciphertext: str | None) -> bool:
    try:
        return is_document_source(ciphertext)
    except (TypeError, ValueError, KeyError):
        return False


def _catalog_metadata(row: Mapping[str, Any]) -> Metadata:
    item = _metadata(row)
    if "encrypted_native_config" in row:
        item["editor_format"] = "json-v1" if _is_modern(row["encrypted_native_config"]) else "unsupported"
    return item


class SqlCatalogRecords:
    def __init__(self, db: AsyncSession, *, include_editor_format: bool = False) -> None:
        self.db = db
        self.include_editor_format = include_editor_format

    async def list_metadata(self) -> list[Metadata]:
        rows = await repository.list_saved(self.db, include_source=self.include_editor_format)
        return [_catalog_metadata(item) for item in rows]

    async def read_metadata(self, config_id: str) -> RecordDetail | None:
        row = await repository.saved_row(self.db, config_id)
        if row is None:
            return None
        return RecordDetail(_metadata(row), _is_modern(row["encrypted_native_config"]))

    async def rename(self, config_id: str, expected_revision: int, name: str) -> bool:
        return await repository.rename_saved(self.db, config_id, expected_revision, name)

    async def copy(self, config_id: str, expected_revision: int, name: str) -> Metadata | None:
        result = await repository.copy_saved(self.db, config_id, expected_revision, name)
        return _metadata(result) if result is not None else None

    async def remove_unassigned(self, config_id: str, expected_revision: int) -> DeleteOutcome:
        return DeleteOutcome(await repository.delete_unassigned(self.db, config_id, expected_revision))

    async def capture_candidate(self, node_uuid: str) -> NodeCapture[dict] | None:
        row = await repository.node_snapshot(self.db, node_uuid)
        if row is None:
            return None
        return NodeCapture(
            row["status"], row["revision"], row["applied_revision"], bool(row["encrypted_native_config"]), row,
        )

    async def save_capture(self, name: str, source: dict) -> Metadata:
        return _metadata(await repository.save_snapshot(self.db, name, source))

    async def assigned_nodes(self, config_id: str, *, modern: bool) -> list[dict]:
        return await repository.list_assignments(self.db, config_id, document_v1=modern)

    async def rollback_revisions(self, config_id: str) -> dict[str, int]:
        rows = (await self.db.execute(select(history.c.document, history.c.revision).where(
            history.c.blaze_id == config_id, history.c.document.like("node:%"),
        ))).all()
        return {document.removeprefix("node:"): revision for document, revision in rows}

    async def eligible_and_blocked(self) -> tuple[list[dict], list[dict]]:
        blocked: list[dict] = []
        targets = await repository.assignment_targets(self.db, blocked=blocked)
        return targets, blocked


def saved_catalog(db: AsyncSession, *, include_editor_format: bool = False) -> SavedCatalog[dict]:
    return SavedCatalog(SqlCatalogRecords(db, include_editor_format=include_editor_format), configuration_name)


_CATALOG_COLUMNS = blazecore_saved_configs.c


def _ordered_metadata():
    c = _CATALOG_COLUMNS
    stmt = select(c.id, c.name, c.revision, c.native_summary, c.created_at, c.updated_at)
    return stmt.where(c.archived_at.is_(None)).order_by(c.name, c.id)


async def _search_metadata(db: AsyncSession, query: CatalogPageQuery) -> list[Metadata]:
    selected: list[Metadata] = []
    skipped = 0
    needle = query.needle
    cursor = await db.stream(_ordered_metadata().execution_options(yield_per=100))
    try:
        async for row in cursor.mappings():
            if not catalog_match(row["name"], row["native_summary"], needle):
                continue
            if skipped < query.offset:
                skipped += 1
                continue
            selected.append(_metadata(row))
            if len(selected) > query.limit:
                break
    finally:
        await cursor.close()
    return selected


async def _metadata_window(db: AsyncSession, query: CatalogPageQuery) -> list[Metadata]:
    if query.needle:
        return await _search_metadata(db, query)
    stmt = _ordered_metadata().offset(query.offset).limit(query.limit + 1)
    return [_metadata(row) for row in (await db.execute(stmt)).mappings()]


def _format(ciphertext: str) -> EditorFormat:
    try:
        return "json-v1" if is_document_source(ciphertext) else "unsupported"
    except TlsPresetError:
        raise CatalogFormatUnavailable("Unable to verify saved configuration formats") from None
    except (TypeError, ValueError, KeyError):
        return "unsupported"


async def _attach_formats(db: AsyncSession, selected: list[Metadata]) -> None:
    if not selected:
        return
    c = _CATALOG_COLUMNS
    stmt = select(c.id, c.revision, c.encrypted_native_config).where(c.id.in_([item["id"] for item in selected]))
    source = {config_id: (revision, ciphertext) for config_id, revision, ciphertext in (await db.execute(stmt))}
    if any(source.get(item["id"], (None, None))[0] != item["revision"] for item in selected):
        raise RecordConflict("A configuration changed while loading the page; refresh and try again")
    for item in selected:
        item["editor_format"] = _format(source[item["id"]][1])


async def read_catalog_page(db: AsyncSession, query: CatalogPageQuery) -> CatalogPage:
    window = await _metadata_window(db, query)
    selected = window[:query.limit]
    await _attach_formats(db, selected)
    return {"items": selected, "next_offset": query.offset + query.limit if len(window) > query.limit else None}
