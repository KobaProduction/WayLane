import asyncio
from contextlib import AsyncExitStack
from datetime import UTC, datetime as dt, timedelta as td

import aiohttp
from pydantic import ValidationError
from sqlalchemy import delete

from app import on_shutdown, scheduler
from app.db import GetDB
from app.db.models import NotificationReminder
from app.models.settings import Webhook, WebhookInfo
from app.notification.nats_queue import NotificationDelivery, NotificationQueue
from app.notification.queue_manager import (
    WebhookNotification,
    get_webhook_queue,
    shutdown_webhook_queue,
)
from app.notification_delivery.application import collect_due_webhooks, dispatch_webhooks
from app.notification_delivery.domain import WebhookEnvelope, WebhookRetryPolicy
from app.settings import webhook_settings
from app.utils.http_client import create_outbound_http_session
from app.utils.logger import get_logger
from config import job_settings, runtime_settings

logger = get_logger("send-notification")


BATCH_SIZE = 50
MAX_BATCHES_PER_RUN = 10
WEBHOOK_CONCURRENCY = 8


async def _send_webhook(client: aiohttp.ClientSession, webhook: WebhookInfo, payloads: list[dict]) -> bool:
    headers = {"x-webhook-secret": webhook.secret} if webhook.secret else None
    try:
        async with client.post(webhook.url, json=payloads, headers=headers) as response:
            if response.status in (200, 201, 202, 204):
                return True
            # Response bodies and URLs can contain credentials or unbounded data.
            logger.warning("Webhook delivery failed with HTTP %s", response.status)
    except (aiohttp.ClientError, TimeoutError):
        logger.warning("Webhook delivery failed due to a connection error or timeout")
    return False


def _queue_payload(envelope: WebhookEnvelope) -> dict:
    return {"type": "webhook", "payload": envelope.payload, "send_at": envelope.send_at,
            "tries": envelope.tries, "pending_webhooks": envelope.pending_webhooks}


class _WebhookReservation:
    def __init__(self, delivery: NotificationDelivery):
        self.delivery = delivery

    async def prepare(self, envelope: WebhookEnvelope) -> bool:
        try:
            await self.delivery.prepare(_queue_payload(envelope))
        except asyncio.QueueFull:
            return False
        return True

    async def release(self, delay: float) -> None:
        await self.delivery.release(delay=delay)

    async def retry(self, envelope: WebhookEnvelope, delay: float) -> None:
        await self.delivery.retry(_queue_payload(envelope), delay=delay)

    async def ack(self) -> None:
        await self.delivery.ack()


class _WebhookDispatch:
    def __init__(self, client: aiohttp.ClientSession, destinations: dict[str, WebhookInfo]):
        self.client = client
        self.destinations = destinations

    async def send(self, destination: str, payloads: list[dict]) -> bool:
        return await _send_webhook(self.client, self.destinations[destination], payloads)

    def now(self) -> float:
        return dt.now(UTC).timestamp()

    def capacity_deferred(self) -> None:
        logger.warning("Deferring webhook notification until retry capacity is available")

    def attempts_exhausted(self, count: int) -> None:
        logger.warning("Webhook notification exhausted its delivery attempts for %s destinations", count)


class _WebhookIntake:
    def __init__(self, queue: NotificationQueue, reservations: AsyncExitStack) -> None:
        self.queue = queue
        self.reservations = reservations

    async def reserve(self) -> NotificationDelivery | None:
        delivery = await self.queue.dequeue(timeout=1)
        if delivery is not None:
            await self.reservations.enter_async_context(delivery)
        return delivery

    def decode(self, delivery: NotificationDelivery) -> WebhookEnvelope | None:
        try:
            item = WebhookNotification.model_validate(delivery.data)
        except ValidationError:
            return None
        return WebhookEnvelope(item.payload, item.send_at, item.tries, item.pending_webhooks)

    async def ack(self, delivery: NotificationDelivery, *, malformed: bool = False) -> None:
        if malformed:
            logger.error("Discarding malformed webhook notification")
        await delivery.ack()

    async def release(self, delivery: NotificationDelivery, delay: float) -> None:
        await delivery.release(delay=delay)


async def _send_batch(
    client: aiohttp.ClientSession, settings: Webhook, batch: list[tuple[NotificationDelivery, WebhookEnvelope]]
):
    webhooks = {webhook.url: webhook for webhook in settings.webhooks}
    reservations = [(_WebhookReservation(delivery), envelope) for delivery, envelope in batch]
    await dispatch_webhooks(
        reservations, list(webhooks), WebhookRetryPolicy(settings.timeout, settings.recurrent),
        _WebhookDispatch(client, webhooks), concurrency=WEBHOOK_CONCURRENCY,
    )


async def send_notifications():
    """Deliver bounded batches while retaining ownership until delivery/retry is safe."""
    settings: Webhook = await webhook_settings()
    if not settings.enable:
        return

    queue = get_webhook_queue()
    async with create_outbound_http_session(proxy=settings.proxy_url or None) as client:
        for _ in range(MAX_BATCHES_PER_RUN):
            async with AsyncExitStack() as reservations:
                batch = await collect_due_webhooks(
                    _WebhookIntake(queue, reservations), max_reads=BATCH_SIZE,
                    attempts=settings.recurrent, clock=lambda: dt.now(UTC).timestamp(),
                )
                if batch.ready:
                    await _send_batch(client, settings, batch.ready)
                if batch.exhausted:
                    break


async def delete_expired_reminders() -> None:
    async with GetDB() as db:
        # Get current UTC time and convert to naive datetime
        now_utc = dt.now(tz=UTC)
        now_naive = now_utc.replace(tzinfo=None)

        result = await db.execute(delete(NotificationReminder).where(NotificationReminder.expires_at < now_naive))
        await db.commit()
        logger.info(f"Cleaned up {result.rowcount} expired reminders")


async def send_pending_notifications_before_shutdown():
    logger.info("Webhook final flush before shutdown")
    await send_notifications()


if runtime_settings.role.runs_scheduler:
    scheduler.add_job(
        send_notifications,
        "interval",
        seconds=job_settings.send_notifications_interval,
        max_instances=1,
        coalesce=True,
        id="send_notifications",
        replace_existing=True,
    )
    scheduler.add_job(
        delete_expired_reminders,
        "interval",
        hours=6,
        start_date=dt.now(UTC) + td(minutes=5),
        id="delete_expired_notification_reminders",
        replace_existing=True,
    )
    on_shutdown(send_pending_notifications_before_shutdown)
    on_shutdown(shutdown_webhook_queue)  # Must run after flush to keep queue alive
