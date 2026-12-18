"""Choose and enqueue at most one generation per authorized locked target."""

from datetime import datetime

from .domain import (
    ManualQueued,
    ManualReadiness,
    ManualSyncConfirmationRequired,
    ManualSyncConflict,
    ManualSyncRequest,
    ReconcileConflict,
    Target,
    manual_readiness,
    prepare_manual_sync,
)
from .ports import ManualSyncStore, ReconcileStore


async def enqueue_changes(store: ReconcileStore, *, commit: bool, max_targets: int) -> int:
    # No opt-in binding means no need to acquire a write transaction.
    if not await store.has_bindings():
        return 0
    if commit:
        await store.begin()
    targets = await store.lock_targets(max_targets + 1)
    if len(targets) > max_targets:
        raise ReconcileConflict("Too many Nodes for one subscription reconcile")
    count, deferred = await _stage_automatic_targets(store, targets)
    if (count or deferred) and commit:
        await store.commit()
    return count


async def _stage_automatic_targets(store: ReconcileStore, targets: list[Target]) -> tuple[int, bool]:
    deferred = [current.node for current in targets if current.defer_subscription_refresh()]
    if deferred:
        await store.defer_blocked(deferred)
    applicable = [current for current in targets if not current.defer_subscription_refresh()]
    for current in applicable:
        if not await store.compare_and_enqueue(current, current.next_action()):
            # A partial batch must never escape, even when the caller owns the transaction.
            await store.rollback()
            raise ReconcileConflict("Concurrent subscription reconcile; retry with current state")
    return len(applicable), bool(deferred)


async def read_manual_sync(store: ManualSyncStore, node: str, now: datetime) -> ManualReadiness:
    return manual_readiness(node, await store.current(node), now)


async def queue_manual_sync(
    store: ManualSyncStore, node: str, request: ManualSyncRequest, now: datetime,
) -> ManualQueued:
    if not request.confirmed:
        raise ManualSyncConfirmationRequired("Confirm synchronization for this Node and generation")
    try:
        receipt = prepare_manual_sync(node, await store.current(node, lock=True), request, now)
        if not await store.queue(node, request.expected_generation, now):
            raise ManualSyncConflict("Xray state changed while queuing subscription synchronization")
    except ManualSyncConflict:
        await store.rollback()
        raise
    await store.commit()
    return receipt
