import asyncio

from app import scheduler
from app.db import GetDB
from app.db.crud.subscription import autodelete_expired_subscriptions
from app.jobs.dependencies import SYSTEM_ADMIN
from app.models.subscription_models import SubscriptionNotificationResponse
from app.notification_delivery.adapters import events as notification
from app.observability.adapters.logging import get_logger
from app.subscription.adapters.delivery_runtime import sync_subscription_access
from app.subscription.application.expiry_cleanup import dispatch_expired_deletions
from config import job_settings, runtime_settings, user_cleanup_settings

logger = get_logger("jobs")


def _notify_expired_deletion(user: SubscriptionNotificationResponse) -> None:
    asyncio.create_task(notification.remove_subscription(user=user, by=SYSTEM_ADMIN))
    logger.info(f"Subscription `{user.uuid}` has been deleted due to expiration.")


async def remove_expired_subscriptions():
    async with GetDB() as db:
        await dispatch_expired_deletions(
            lambda: autodelete_expired_subscriptions(db, user_cleanup_settings.include_limited_accounts),
            lambda: sync_subscription_access(None),
            _notify_expired_deletion,
        )


if runtime_settings.role.runs_scheduler:
    scheduler.add_job(
        remove_expired_subscriptions,
        "interval",
        coalesce=True,
        seconds=job_settings.remove_expired_subscriptions_interval,
        max_instances=1,
        id="remove_expired_subscriptions",
        replace_existing=True,
    )
