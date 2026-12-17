from collections.abc import Awaitable, Callable
from datetime import datetime
from uuid import UUID

from app.subscription.ports.expiry_cleanup import ExpiryDeletionStore


async def delete_due_subscriptions[Receipt](
    store: ExpiryDeletionStore[Receipt], include_limited_users: bool, *, clock: Callable[[], datetime]
) -> list[Receipt]:
    due: list[UUID] = []
    for candidate in await store.candidates(include_limited_users):
        deadline = candidate.deadline()
        if deadline is not None and deadline <= clock():
            due.append(candidate.subscription_uuid)
    if not due:
        return []
    receipts = await store.snapshot(due)
    await store.commit_deletion(due)
    return receipts


async def dispatch_expired_deletions[Receipt](
    delete_due: Callable[[], Awaitable[list[Receipt]]],
    reconcile: Callable[[], Awaitable[None]],
    notify: Callable[[Receipt], None],
) -> None:
    receipts = await delete_due()
    if receipts:
        await reconcile()
        for receipt in receipts:
            notify(receipt)
