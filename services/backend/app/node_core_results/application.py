"""Apply a result, or return stale without mutating state or recording an event."""

from .domain import CoreResult, reconcile
from .ports import ResultStore


async def accept_result(store: ResultStore, result: CoreResult) -> bool:
    await store.lock()
    current = await store.current(result)
    update = reconcile(result, current)
    if current is None or update is None:
        return False
    if not await store.write(result, update):
        await store.rollback()
        return False
    await store.publish_event(result, current.action)
    await store.commit()
    return True
