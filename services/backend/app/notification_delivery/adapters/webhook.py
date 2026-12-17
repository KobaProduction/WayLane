"""Generic outgoing notification events; no product user/contact payloads.

Device-registration callbacks are separately persisted and HMAC-signed by
:mod:`app.device_webhook_delivery.adapters.runtime` and must remain independent of this queue.
"""

from datetime import UTC, datetime as dt
from typing import Any
from uuid import UUID

from fastapi.encoders import jsonable_encoder
from pydantic import BaseModel, Field

from app.models.subscription_models import SubscriptionNotificationResponse
from app.notification_delivery.application import publish_webhook_messages
from app.settings import webhook_settings

from .queue_manager import enqueue_webhook


def get_current_timestamp() -> float:
    return dt.now(UTC).timestamp()


class Notification(BaseModel):
    enqueued_at: float = Field(default_factory=get_current_timestamp)
    send_at: float = Field(default_factory=get_current_timestamp)
    tries: int = Field(default=0)


class PanelEvent(Notification):
    """A secret-free event addressed by the canonical subscription UUID."""

    action: str
    resource: str
    resource_id: str | int | None = None
    subscription_uuid: UUID | None = None
    actor: str | None = None
    details: dict[str, Any] | None = None


async def status_change(subscription: SubscriptionNotificationResponse) -> None:
    await notify(
        PanelEvent(
            action=f"subscription.status.{subscription.status.value}",
            resource="subscription",
            subscription_uuid=subscription.uuid,
        )
    )


class _QueuedWebhookPublisher:
    async def enabled(self) -> bool:
        return (await webhook_settings()).enable

    async def enqueue(self, message: Notification | dict) -> None:
        await enqueue_webhook(jsonable_encoder(message))


async def notify(message: Notification | dict) -> None:
    await publish_webhook_messages((message,), _QueuedWebhookPublisher())


async def bulk_notify(messages: list[Notification | dict]) -> None:
    await publish_webhook_messages(messages, _QueuedWebhookPublisher())
