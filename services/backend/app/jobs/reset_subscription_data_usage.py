import asyncio

from app.db import GetDB
from app.db.crud.subscription import bulk_reset_subscription_data_usage, get_subscriptions_to_reset_data_usage
from app.jobs.dependencies import SYSTEM_ADMIN
from app.notification_delivery.adapters import events as notification
from app.observability.adapters.logging import get_logger
from app.operator_context.adapters import OperatorType
from app.subscription.adapters.delivery_runtime import sync_subscriptions
from app.subscription.adapters.management import SubscriptionManagementOperation
from config import usage_settings

logger = get_logger("jobs")
user_operator = SubscriptionManagementOperation(operator_type=OperatorType.SYSTEM)


async def reset_data_usage():
    async with GetDB() as db:
        users = await get_subscriptions_to_reset_data_usage(db)
        old_statuses = {user.uuid: user.status for user in users}

        updated_users = await bulk_reset_subscription_data_usage(
            db,
            users,
            clean_chart_data=usage_settings.reset_user_usage_clean_chart_data,
        )

        await sync_subscriptions(updated_users)
        for db_user in updated_users:
            user = await user_operator.validate_subscription(db_user)
            asyncio.create_task(notification.reset_subscription_data_usage(user, SYSTEM_ADMIN))

            if old_statuses.get(user.uuid) != user.status:
                asyncio.create_task(notification.subscription_status_change(user, SYSTEM_ADMIN))

            logger.info(f'Subscription data usage reset for Subscription "{user.uuid}"')
