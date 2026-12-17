from app.core_ordering.domain import exact_members, reuse_requested_slots
from app.core_ordering.ports import CoreOrderStore


class CoreOrdering:
    def __init__(self, store: CoreOrderStore) -> None:
        self.store = store

    async def reorder(self, ordered_ids: list[int]) -> bool:
        if not ordered_ids or not exact_members(ordered_ids, await self.store.lock(ordered_ids)):
            return False
        positions = await self.store.current_positions(ordered_ids)
        permutation = reuse_requested_slots(ordered_ids, positions)
        if permutation is None:
            return False
        await self.store.set_positions(permutation)
        await self.store.commit()
        return True
