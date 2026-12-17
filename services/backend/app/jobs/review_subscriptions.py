import asyncio
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime as dt, timedelta as td

from sqlalchemy.ext.asyncio import AsyncSession

from app import scheduler
from app.db import GetDB
from app.db.crud.subscription import (
    bulk_create_notification_reminders,
    get_active_to_expire_subscriptions,
    get_active_to_limited_subscriptions,
    get_days_left_reached_subscriptions,
    get_usage_percentage_reached_subscriptions,
    update_subscriptions_status,
)
from app.db.models import ReminderType, Subscription, SubscriptionStatus
from app.jobs.dependencies import SYSTEM_ADMIN
from app.notification_delivery.adapters import events as notification
from app.notification_delivery.application import queue_threshold_reminders
from app.notification_delivery.domain import ThresholdCandidate, ThresholdKind
from app.observability.adapters.logging import get_logger
from app.operator_context.adapters import OperatorType
from app.settings import webhook_settings
from app.subscription.adapters.delivery_runtime import nudge_subscription_reconcile
from app.subscription.adapters.management import SubscriptionManagementOperation
from app.subscription.application.scheduled_review import apply_scheduled_review
from config import job_settings, runtime_settings

logger = get_logger("review-subscriptions")
user_operator = SubscriptionManagementOperation(operator_type=OperatorType.SYSTEM)


async def _notify_status_change(db_user: Subscription, status: SubscriptionStatus) -> None:
    user = await user_operator.validate_subscription(db_user)
    asyncio.create_task(notification.subscription_status_change(user, SYSTEM_ADMIN))
    logger.info(f'Subscription "{user.uuid}" status changed to {status.value}')


class _ScheduledReviewEffects:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def persist(self, subscriptions: list[Subscription], status: str) -> list[Subscription]:
        return await update_subscriptions_status(self.db, subscriptions, SubscriptionStatus(status))

    async def sync(self, subscriptions: list[Subscription]) -> None:
        if subscriptions:
            await nudge_subscription_reconcile()

    async def notify(self, subscription: Subscription, status: str) -> None:
        await _notify_status_change(subscription, SubscriptionStatus(status))


async def apply_status_changes(db: AsyncSession, subscriptions: list[Subscription], status: SubscriptionStatus) -> None:
    """Revoke expired/limited node access; commercial renewal belongs exclusively to VPN Core.

    The panel never activates a next plan on its own. A renewal must arrive
    through the scoped Core entitlement/policy API with its revision.
    """
    await apply_scheduled_review(subscriptions, status, _ScheduledReviewEffects(db))


async def expire_users_job():
    async with GetDB() as db:
        if expired_users := await get_active_to_expire_subscriptions(db):
            await apply_status_changes(db, expired_users, SubscriptionStatus.expired)


async def limit_users_job():
    async with GetDB() as db:
        if limited_users := await get_active_to_limited_subscriptions(db):
            await apply_status_changes(db, limited_users, SubscriptionStatus.limited)


class _ThresholdReminders:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def find_due(self, kind: ThresholdKind, threshold: int) -> list[ThresholdCandidate]:
        if kind is ThresholdKind.usage:
            users = await get_usage_percentage_reached_subscriptions(self.db, threshold)
            return [ThresholdCandidate(user.uuid, user.usage_percentage, user.expire) for user in users]
        users = await get_days_left_reached_subscriptions(self.db, threshold)
        return [ThresholdCandidate(user.uuid, user.days_left, user.expire) for user in users]

    async def record(self, kind: ThresholdKind, threshold: int, candidates: list[ThresholdCandidate]) -> None:
        reminder = ReminderType.data_usage if kind is ThresholdKind.usage else ReminderType.expiration_date
        await bulk_create_notification_reminders(self.db, [
            {"subscription_uuid": item.subscription_uuid, "type": reminder,
             "threshold": threshold, "expires_at": item.expires_at}
            for item in candidates
        ])

    def prepare(self, kind: ThresholdKind, candidates: list[ThresholdCandidate]) -> Callable[[], Awaitable[None]]:
        action, key = (
            ("usage_threshold", "used_percent") if kind is ThresholdKind.usage else ("expiry_threshold", "days_left")
        )
        events = [
            notification.wh.PanelEvent(
                action="subscription." + action,
                resource="subscription",
                subscription_uuid=item.subscription_uuid,
                details={key: item.observed},
            )
            for item in candidates
        ]

        async def enqueue() -> None:
            await notification.wh.bulk_notify(events)

        return enqueue


async def usage_percent_notification_job():
    settings = await webhook_settings()
    if not settings.enable:
        return
    async with GetDB() as db:
        await queue_threshold_reminders(ThresholdKind.usage, settings.usage_percent, _ThresholdReminders(db))


async def days_left_notification_job():
    settings = await webhook_settings()
    if not settings.enable:
        return
    async with GetDB() as db:
        await queue_threshold_reminders(ThresholdKind.expiry, settings.days_left, _ThresholdReminders(db))


if runtime_settings.role.runs_scheduler:
    now = dt.now(UTC)
    interval = int(job_settings.review_subscriptions_interval / 4)

    # Register each job separately
    scheduler.add_job(
        expire_users_job,
        "interval",
        seconds=job_settings.review_subscriptions_interval,
        coalesce=True,
        max_instances=1,
        start_date=now,
        id="expire_users",
        replace_existing=True,
    )
    scheduler.add_job(
        limit_users_job,
        "interval",
        seconds=job_settings.review_subscriptions_interval,
        coalesce=True,
        max_instances=1,
        start_date=now + td(seconds=interval),
        id="limit_users",
        replace_existing=True,
    )
    scheduler.add_job(
        usage_percent_notification_job,
        "interval",
        seconds=job_settings.review_subscriptions_interval,
        coalesce=True,
        max_instances=1,
        start_date=now + td(seconds=interval * 2),
        id="usage_percent_notification",
        replace_existing=True,
    )
    scheduler.add_job(
        days_left_notification_job,
        "interval",
        seconds=job_settings.review_subscriptions_interval,
        coalesce=True,
        max_instances=1,
        start_date=now + td(seconds=interval * 3),
        id="days_left_notification",
        replace_existing=True,
    )
