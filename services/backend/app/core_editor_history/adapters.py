"""Bind history policy to existing SQL snapshots, codecs and save operations."""

from collections.abc import Awaitable, Callable
from typing import Protocol

from sqlalchemy.ext.asyncio import AsyncSession

from app.blazecore_native_gate.adapters.document import validate_document_entries
from app.core_catalog_fields.domain.codec import import_document
from app.core_configs_catalog.adapters import editor as catalog, repository
from app.core_configs_catalog.adapters.document import modern_entries
from app.db import editor_history
from app.db.models import CoreConfig, CoreType
from app.models.admin import AdminDetails
from app.models.core import CoreCreate

from .domain import ActiveBlaze


class _CoreVersion(Protocol):
    @property
    def revision(self) -> int: ...


class _Modified(Protocol):
    @property
    def core(self) -> _CoreVersion: ...


type ModifyCore = Callable[[AsyncSession, int, CoreCreate, AdminDetails], Awaitable[_Modified]]


class SQLVersionHistory:
    def __init__(self, db: AsyncSession):
        self.db = db

    async def versions(self, document: str) -> list[dict]:
        return await editor_history.versions(self.db, document)

    async def snapshot(self, document: str, revision: int) -> dict | None:
        return await editor_history.snapshot(self.db, document, revision)

    def imported(self, document: dict) -> list[dict]:
        entries = import_document(document)
        validate_document_entries(entries, {})
        return entries

    def archived(self, snapshot: dict) -> list[dict]:
        return modern_entries(snapshot["graph"])


class SQLRestoreTarget(SQLVersionHistory):
    def __init__(self, db: AsyncSession, modify_xray: ModifyCore, actor: AdminDetails):
        super().__init__(db)
        self.modify_xray = modify_xray
        self.actor = actor

    async def is_xray(self, identifier: int) -> bool:
        current = await self.db.get(CoreConfig, identifier)
        return current is not None and current.type == CoreType.xray

    async def restore_xray(self, identifier: int, revision: int, archived: dict) -> int:
        result = await self.modify_xray(
            self.db, identifier, CoreCreate(**archived, type="xray", expected_revision=revision), self.actor,
        )
        return result.core.revision

    async def active_blaze(self, identifier: str) -> ActiveBlaze[dict] | None:
        row = await repository.saved_row(self.db, identifier)
        return ActiveBlaze(row["revision"], row) if row else None

    async def restore_blaze(self, recorded: dict, archived: dict) -> int:
        result = await catalog.restore_editor_snapshot(self.db, recorded, archived)
        return result["revision"]
