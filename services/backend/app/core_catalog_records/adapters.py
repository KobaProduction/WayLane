"""Translate catalog ports to the existing revision-fenced SQL repository."""

from collections.abc import Mapping
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core_configs_catalog.adapters import repository
from app.core_configs_catalog.adapters.document import is_document_source
from app.core_configs_catalog.domain import configuration_name
from app.db.models import core_editor_history as history

from .application import SavedCatalog
from .domain import DeleteOutcome, Metadata, NodeCapture, RecordDetail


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
