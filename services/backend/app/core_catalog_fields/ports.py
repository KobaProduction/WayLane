"""Storage and native-document boundary for scoped editor operations."""

from typing import Protocol

from .domain import FieldRevision, NativeEntries


class FieldStore[Snapshot](Protocol):
    async def load(self, config_id: str) -> FieldRevision[Snapshot] | None: ...
    def decode(self, document: FieldRevision[Snapshot]) -> NativeEntries: ...
    async def save(self, document: FieldRevision[Snapshot], entries: NativeEntries) -> dict: ...
