from app.core_deletion.domain import CoreDeletionProtected, CoreDeletionSelectionIncomplete, CoreStillAssigned
from app.core_deletion.ports import CoreAssignmentReader


class CoreDeletionGuard:
    def __init__(self, assignments: CoreAssignmentReader) -> None:
        self.assignments = assignments

    async def admit_single(self, core_id: int) -> None:
        self._ensure_no_default([core_id])
        await self.ensure_unassigned([core_id])

    async def admit_bulk(self, requested_ids: list[int], found_ids: list[int]) -> None:
        if set(requested_ids) - set(found_ids):
            raise CoreDeletionSelectionIncomplete("Core not found")
        self._ensure_no_default(found_ids)
        await self.ensure_unassigned(found_ids)

    @staticmethod
    def _ensure_no_default(core_ids: list[int]) -> None:
        if 1 in core_ids:
            raise CoreDeletionProtected("Cannot delete default core config")

    async def ensure_unassigned(self, core_ids: list[int]) -> None:
        if core_ids and await self.assignments.has_persisted_binding(core_ids):
            raise CoreStillAssigned("Core is assigned to an autonomous Node; apply another profile first")
