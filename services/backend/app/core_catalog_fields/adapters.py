"""Bind the native editor operations to existing encrypted SQL persistence."""

from collections.abc import Awaitable, Callable

from sqlalchemy.ext.asyncio import AsyncSession

from app.core_configs_catalog.adapters import repository

from .domain import FieldRevision, NativeEntries

type WriteDocument = Callable[[AsyncSession, dict, NativeEntries], Awaitable[dict]]


class SqlFieldStore:
    def __init__(
        self,
        db: AsyncSession,
        decode: Callable[[str | None], NativeEntries],
        write: WriteDocument,
    ) -> None:
        self.db = db
        self._decode = decode
        self._write = write

    async def load(self, config_id: str) -> FieldRevision[dict] | None:
        row = await repository.saved_row(self.db, config_id)
        return FieldRevision(row["id"], row["revision"], row) if row is not None else None

    def decode(self, document: FieldRevision[dict]) -> NativeEntries:
        return self._decode(document.snapshot["encrypted_native_config"])

    async def save(self, document: FieldRevision[dict], entries: NativeEntries) -> dict:
        return await self._write(self.db, document.snapshot, entries)
