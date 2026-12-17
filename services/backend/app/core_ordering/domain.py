from collections.abc import Sequence
from dataclasses import dataclass


@dataclass(frozen=True, slots=True)
class CoreOrderPosition:
    core_id: int
    sort_order: int


def exact_members(requested: Sequence[int], found: Sequence[int]) -> bool:
    requested_set = set(requested)
    return len(requested) == len(found) == len(requested_set) and requested_set == set(found)


def reuse_requested_slots(
    ordered_ids: Sequence[int], current_positions: Sequence[CoreOrderPosition]
) -> dict[int, int] | None:
    if not exact_members(ordered_ids, [position.core_id for position in current_positions]):
        return None
    # Reuse the selected sort slots, including ties. No unselected position can move.
    slots = sorted(position.sort_order for position in current_positions)
    return dict(zip(ordered_ids, slots, strict=True))
