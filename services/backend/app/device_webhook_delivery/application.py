import asyncio
from collections.abc import Awaitable, Callable
from datetime import datetime, timedelta
from uuid import UUID

from .domain import (
    RETRY_CONCURRENCY,
    AttemptClaim,
    ClaimedAttempt,
    DeliverySettings,
    SendOutcome,
    batch_counts,
    bounded_retry_limit,
    complete_attempt,
    pending_event,
)
from .ports import DeliveryObserver, DeviceEventEnqueue, WebhookPersistence


async def enqueue_device_event(
    writer: DeviceEventEnqueue,
    event_type: str,
    subscription_uuid: UUID,
    hwid: str | None,
    details: dict | None,
    *,
    enabled: Callable[[], Awaitable[bool]],
    new_id: Callable[[], str],
    clock: Callable[[], datetime],
) -> str | None:
    if not await enabled():
        return None
    confirmed = await writer.find_subscription_uuid(subscription_uuid)
    if confirmed is None:
        return None
    event = pending_event(new_id(), event_type, confirmed, hwid, details, clock())
    await writer.add_pending(event)
    return event.id


class DeviceDelivery:
    def __init__(
        self,
        store: WebhookPersistence,
        settings: Callable[[], Awaitable[DeliverySettings]],
        clock: Callable[[], datetime],
        new_id: Callable[[], str],
        observer: DeliveryObserver,
    ) -> None:
        self.store = store
        self.settings = settings
        self.clock = clock
        self.new_id = new_id
        self.observer = observer

    async def deliver(
        self,
        event_id: str,
        force: bool,
        *,
        signing_ready: bool,
        send: Callable[[dict, DeliverySettings], Awaitable[SendOutcome]],
    ) -> bool:
        async with self.store.transaction() as tx:
            settings = await self.settings()
            if not settings.enabled or not settings.url or not signing_ready:
                return False
            now = self.clock()
            claim = AttemptClaim(event_id, self.new_id(), now, now + timedelta(seconds=15), force)
            claimed = await tx.claim(claim)
            if claimed is None:
                return False
        return await self._send_and_finish(send, claim, claimed, settings)

    async def _send_and_finish(
        self,
        send: Callable[[dict, DeliverySettings], Awaitable[SendOutcome]],
        claim: AttemptClaim,
        claimed: ClaimedAttempt,
        settings: DeliverySettings,
    ) -> bool:
        outcome = await send(claimed.payload, settings)
        completion = complete_attempt(claimed.attempts, outcome, self.clock())
        finalized = await self.store.finish(claim, completion)
        if finalized:
            self.observer.completed(claim.event_id, claimed.attempts, completion)
        return outcome.ok and finalized

    async def retry_due(
        self, limit: int, delivery: Callable[[str], Awaitable[bool]]
    ) -> dict[str, int]:
        now = self.clock()
        async with self.store.transaction() as tx:
            exhausted = await tx.exhaust_expired(now)
            if exhausted:
                await tx.commit()
                self.observer.exhausted_on_recovery(exhausted)
            settings = await self.settings()
            if not settings.enabled or not settings.url:
                return batch_counts(0, 0)
            events = await tx.due_events(now, bounded_retry_limit(limit))
        return await self._process_due(events, delivery)

    async def _process_due(
        self, events: list[str], delivery: Callable[[str], Awaitable[bool]]
    ) -> dict[str, int]:
        semaphore = asyncio.Semaphore(RETRY_CONCURRENCY)

        async def attempt(identifier: str) -> bool:
            async with semaphore:
                try:
                    return bool(await delivery(identifier))
                except Exception as error:
                    self.observer.failed_worker(identifier, error)
                    return False

        results = await asyncio.gather(*(attempt(identifier) for identifier in events))
        delivered = sum(results)
        if events:
            self.observer.batch(len(events), delivered)
        return batch_counts(len(events), delivered)

    async def requeue_exhausted(self, event_id: str) -> bool:
        changed = await self.store.requeue(event_id)
        if changed:
            self.observer.requeued(event_id)
        return changed

    async def retry_pending(self, limit: int, force_delivery: Callable[[str], Awaitable[bool]]) -> dict[str, int]:
        async with self.store.transaction() as tx:
            events = await tx.pending_events(bounded_retry_limit(limit))
        delivered = 0
        for event_id in events:
            delivered += bool(await force_delivery(event_id))
        return batch_counts(len(events), delivered)
