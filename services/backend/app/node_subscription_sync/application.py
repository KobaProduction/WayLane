"""Choose and enqueue at most one generation per authorized locked target."""

from .domain import ReconcileConflict
from .ports import ReconcileStore


async def enqueue_changes(store: ReconcileStore, *, commit: bool, max_targets: int) -> int:
    # No opt-in binding means no need to acquire a write transaction.
    if not await store.has_bindings():
        return 0
    if commit:
        await store.begin()
    targets = await store.lock_targets(max_targets + 1)
    if len(targets) > max_targets:
        raise ReconcileConflict("Too many Nodes for one subscription reconcile")
    for current in targets:
        if not await store.compare_and_enqueue(current, current.next_action()):
            # A partial batch must never escape, even when the caller owns the transaction.
            await store.rollback()
            raise ReconcileConflict("Concurrent subscription reconcile; retry with current state")
    if targets and commit:
        await store.commit()
    return len(targets)
