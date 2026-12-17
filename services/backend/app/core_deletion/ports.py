from typing import Protocol


class CoreAssignmentReader(Protocol):
    async def has_persisted_binding(self, core_ids: list[int]) -> bool: ...
