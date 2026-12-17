"""Resume already-committed subscription refresh intents through the scheduler leader."""

from app import scheduler
from app.subscription.adapters.delivery_runtime import retry_subscription_reconcile
from config import runtime_settings

if runtime_settings.role.runs_scheduler:
    scheduler.add_job(
        retry_subscription_reconcile, "interval", seconds=5, max_instances=1,
        coalesce=True, misfire_grace_time=60, id="retry_subscription_reconcile", replace_existing=True,
    )
