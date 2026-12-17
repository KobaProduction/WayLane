from asyncio import TaskGroup
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass
from typing import Any

from .domain import NotificationFlag, ThresholdKind, WebhookEnvelope, WebhookRetryPolicy, notification_fingerprint
from .ports import (
    AdminUsageWarnings,
    ClaimAudit,
    ClaimSlots,
    NotificationPreferences,
    ThresholdReminders,
    WebhookDispatch,
    WebhookIntake,
    WebhookPublisher,
    WebhookReservation,
)


async def should_emit(
    event_name: str,
    args: tuple[Any, ...],
    kwargs: dict[str, Any],
    *,
    workers: int,
    clock: Callable[[], float],
    slots: ClaimSlots,
    audit: ClaimAudit,
) -> bool:
    if workers <= 1:
        return True

    key = notification_fingerprint(event_name, args, kwargs)
    now = clock()
    if not await slots.local(key, now):
        audit.duplicate(event_name, key, shared=False)
        return False

    if not slots.shared_enabled():
        return True

    try:
        if not await slots.shared(key, now):
            audit.duplicate(event_name, key, shared=True)
            return False
    except Exception as exc:
        # An optional shared store outage must not suppress a locally admitted notification.
        audit.store_unavailable(event_name, exc)
    return True


@dataclass
class _PreparedDelivery:
    reservation: WebhookReservation
    envelope: WebhookEnvelope
    pending: set[str]


async def _prepare(
    batch: list[tuple[WebhookReservation, WebhookEnvelope]],
    destinations: list[str],
    policy: WebhookRetryPolicy,
    dispatch: WebhookDispatch,
) -> list[_PreparedDelivery]:
    prepared = []
    for reservation, envelope in batch:
        targets = destinations if envelope.pending_webhooks is None else envelope.pending_webhooks
        pending = set(targets).intersection(destinations)
        if pending and not await reservation.prepare(envelope.for_destinations(pending)):
            dispatch.capacity_deferred()
            await reservation.release(delay=max(policy.timeout, 1))
            continue
        prepared.append(_PreparedDelivery(reservation, envelope, pending))
    return prepared


async def _send_one(destination: str, prepared: list[_PreparedDelivery], dispatch: WebhookDispatch) -> None:
    targets = [item for item in prepared if destination in item.pending]
    if targets and await dispatch.send(destination, [item.envelope.payload for item in targets]):
        for item in targets:
            item.pending.discard(destination)


async def _settle(prepared: list[_PreparedDelivery], policy: WebhookRetryPolicy, dispatch: WebhookDispatch) -> None:
    when = dispatch.now() + policy.timeout
    for item in prepared:
        if policy.can_retry(item.envelope, item.pending):
            await item.reservation.retry(item.envelope.retry_at(item.pending, when), delay=policy.timeout)
        else:
            if item.pending:
                dispatch.attempts_exhausted(len(item.pending))
            await item.reservation.ack()


async def dispatch_webhooks(
    batch: list[tuple[WebhookReservation, WebhookEnvelope]],
    destinations: list[str],
    policy: WebhookRetryPolicy,
    dispatch: WebhookDispatch,
    *,
    concurrency: int,
) -> None:
    prepared = await _prepare(batch, destinations, policy, dispatch)
    for start in range(0, len(destinations), concurrency):
        async with TaskGroup() as tasks:
            for destination in destinations[start : start + concurrency]:
                tasks.create_task(_send_one(destination, prepared, dispatch))
    await _settle(prepared, policy, dispatch)


async def queue_threshold_reminders(
    kind: ThresholdKind, thresholds: Sequence[int], reminders: ThresholdReminders
) -> None:
    for threshold in thresholds:
        candidates = await reminders.find_due(kind, threshold)
        if candidates:
            # Preserve the existing durable reminder before the best-effort webhook enqueue.
            enqueue = reminders.prepare(kind, candidates)
            await reminders.record(kind, threshold, candidates)
            await enqueue()


async def send_admin_usage_warnings(thresholds: Sequence[int], warnings: AdminUsageWarnings) -> None:
    for threshold in thresholds:
        candidates = [candidate for candidate in await warnings.find_due(threshold) if candidate.has_limit()]
        if not candidates:
            continue
        recorded = await warnings.lock_and_find_recorded([candidate.admin_id for candidate in candidates], threshold)
        accepted = []
        for candidate in candidates:
            if candidate.admin_id in recorded:
                continue
            dispatch = warnings.prepare(candidate.admin_id, candidate.usage_percentage(), threshold)
            try:
                # The existing publisher may queue or drop; record only calls that return normally.
                await dispatch()
            except Exception as exc:
                warnings.send_failed(candidate.admin_id, exc)
            else:
                accepted.append(candidate.admin_id)
        if accepted:
            await warnings.record(accepted, threshold)


@dataclass(frozen=True)
class WebhookIntakeBatch[Reservation]:
    ready: list[tuple[Reservation, WebhookEnvelope]]
    exhausted: bool


async def collect_due_webhooks[Reservation](
    intake: WebhookIntake[Reservation], *, max_reads: int, attempts: int, clock: Callable[[], float]
) -> WebhookIntakeBatch[Reservation]:
    ready = []
    for _ in range(max_reads):
        reservation = await intake.reserve()
        if reservation is None:
            return WebhookIntakeBatch(ready, exhausted=True)
        envelope = intake.decode(reservation)
        if envelope is None:
            await intake.ack(reservation, malformed=True)
            continue
        if envelope.tries >= attempts:
            await intake.ack(reservation)
            continue
        delay = envelope.send_at - clock()
        if delay > 0:
            await intake.release(reservation, delay=delay)
            continue
        ready.append((reservation, envelope))
    return WebhookIntakeBatch(ready, exhausted=False)


async def publish_configured_event(
    flag: NotificationFlag, preferences: NotificationPreferences, publish: Callable[[], Awaitable[None]],
) -> None:
    if await preferences.enabled(flag):
        await publish()


async def publish_webhook_messages[Message](
    messages: Sequence[Message], publisher: WebhookPublisher[Message],
) -> None:
    if await publisher.enabled():
        for message in messages:
            await publisher.enqueue(message)
