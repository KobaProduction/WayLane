from app import scheduler
from app.db import GetDB
from app.observability.adapters.logging import get_logger
from app.subscription_update_history.adapters import SqlSubscriptionHistory
from app.subscription_update_history.adapters.runtime import flush_user_sub_updates
from app.subscription_update_history.application import prune_subscription_history
from config import job_settings, runtime_settings, subscription_env_settings

logger = get_logger("jobs")


async def cleanup_subscription_updates():
    """Clean up excess user subscription updates."""

    removed = await prune_subscription_history(
        flush_user_sub_updates, SqlSubscriptionHistory(GetDB), limit=lambda: subscription_env_settings.clients_limit
    )
    if removed:
        logger.info(f"Cleaned up {removed} old subscription updates")
    else:
        logger.info("No users with excess subscription updates")


if (
    subscription_env_settings.clients_limit
    and subscription_env_settings.clients_limit >= 0
    and runtime_settings.role.runs_scheduler
):
    # Schedule the cleanup job to run every few minutes
    scheduler.add_job(
        cleanup_subscription_updates,
        "interval",
        seconds=job_settings.cleanup_subscription_updates_interval,
        max_instances=1,
        id="cleanup_subscription_updates",
        replace_existing=True,
    )
