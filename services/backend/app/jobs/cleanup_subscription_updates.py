from app.db import GetDB
from app.observability.adapters.logging import get_logger
from app.subscription_update_history.adapters import SqlSubscriptionHistory
from app.subscription_update_history.adapters.runtime import flush_user_sub_updates
from app.subscription_update_history.application import prune_subscription_history
from config import subscription_env_settings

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
