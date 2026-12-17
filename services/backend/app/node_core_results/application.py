"""Apply a result, or return stale without mutating state or recording an event."""

from .domain import CoreResult, reconcile
from .ports import ResultStore


async def accept_result(store: ResultStore, result: CoreResult) -> bool:
    await store.lock()
    update = reconcile(result, await store.current(result))
    if update is None:
        return False
    if not await store.write(result, update):
        await store.rollback()
        return False
    await store.publish_event(result)
    await store.commit()
    return True
