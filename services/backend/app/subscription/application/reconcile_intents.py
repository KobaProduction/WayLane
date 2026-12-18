"""Process bounded refresh work; the desired generation and its acknowledgement commit together."""

from datetime import datetime

from app.subscription.domain.reconcile_intents import ReconcilePageConflict, Sweep, retry_deadline
from app.subscription.ports.reconcile_intents import IntentStore

PAGE_SIZE = 64
DEFERRED_LIMIT = 16


async def _scan_page(store: IntentStore, sweep: Sweep, now: datetime, limit: int) -> int:
    candidates = await store.scan(sweep.cursor, limit + 1)
    page = candidates[:limit]
    count = 0
    for target in page:
        if target.runtime_transition_pending:
            await store.defer(target.node_uuid, retry_deadline(now, 1))
            continue
        if not await store.queue(target):
            raise ReconcilePageConflict("Current Node desired generation changed")
        await store.drop_deferred(target.node_uuid)
        count += 1
    active = sweep.active or sweep.requested
    if len(candidates) <= limit:
        await store.advance(0, active, None)
        return count
    cursor = page[-1].node_uuid
    await store.advance(active, sweep.completed, cursor)
    return count


async def _retry_targets(store: IntentStore, now: datetime, cursor: str | None) -> int:
    count = 0
    due = await store.due_deferred(now, cursor, DEFERRED_LIMIT)
    for item in sorted(due, key=lambda item: item.node_uuid):
        target = await store.target(item.node_uuid)
        if target is None and not await store.is_opted_in(item.node_uuid):
            await store.drop_deferred(item.node_uuid)
        elif target is not None and not target.runtime_transition_pending and await store.queue(target):
            await store.drop_deferred(item.node_uuid)
            count += 1
        else:
            await store.retry_deferred(item, retry_deadline(now, item.attempts + 1))
    return count


async def process_reconcile_intents(store: IntentStore, now: datetime, *, page_size: int = PAGE_SIZE) -> int:
    if not 1 <= page_size <= PAGE_SIZE:
        raise ValueError("Invalid reconcile page size")
    sweep = await store.lock_sweep()
    if sweep is None or not sweep.due(now):
        return 0
    count = await _scan_page(store, sweep, now, page_size)
    await store.commit()
    return count


async def process_deferred_intents(store: IntentStore, now: datetime) -> int:
    # A separate transaction keeps scan/deferred locks in UUID order even when their page ranges differ.
    sweep = await store.lock_sweep()
    if sweep is None:
        return 0
    count = await _retry_targets(store, now, sweep.cursor)
    await store.commit()
    return count
