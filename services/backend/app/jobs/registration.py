"""Explicit interval registrations for the process-owned scheduler."""

from collections.abc import Awaitable, Callable, Iterator
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import NotRequired, Protocol, TypedDict, Unpack

from app.device_webhook_delivery.adapters.runtime import retry_due_device_events
from app.jobs.cleanup_subscription_updates import cleanup_subscription_updates
from app.jobs.remove_expired_subscriptions import remove_expired_subscriptions
from app.jobs.reset_subscription_data_usage import reset_data_usage
from app.jobs.retry_xray_tls_refresh import retry_xray_tls_refresh
from app.jobs.review_admins import limit_admins_job
from app.jobs.review_subscriptions import (
    days_left_notification_job,
    expire_users_job,
    limit_users_job,
    usage_percent_notification_job,
)
from app.jobs.send_notifications import delete_expired_reminders, send_notifications
from app.subscription.adapters.delivery_runtime import retry_subscription_reconcile
from config import job_settings, subscription_env_settings

type Job = Callable[[], Awaitable[None]]


class IntervalOptions(TypedDict):
    id: str
    seconds: int
    replace_existing: bool
    coalesce: NotRequired[bool]
    max_instances: NotRequired[int]
    misfire_grace_time: NotRequired[int]
    start_date: NotRequired[datetime]


class JobRegistry(Protocol):
    def get_job(self, job_id: str) -> object | None: ...

    def add_job(self, func: Job, trigger: str, **options: Unpack[IntervalOptions]) -> object: ...


@dataclass(frozen=True)
class IntervalJob:
    id: str
    run: Job
    seconds: int
    max_instances: int | None = 1
    coalesce: bool | None = True
    misfire_grace_time: int | None = None
    start_after_seconds: int | None = None

    def options(self, boot: datetime) -> IntervalOptions:
        options: IntervalOptions = {"id": self.id, "seconds": self.seconds, "replace_existing": True}
        if self.coalesce is not None:
            options["coalesce"] = self.coalesce
        if self.max_instances is not None:
            options["max_instances"] = self.max_instances
        if self.misfire_grace_time is not None:
            options["misfire_grace_time"] = self.misfire_grace_time
        if self.start_after_seconds is not None:
            options["start_date"] = boot + timedelta(seconds=self.start_after_seconds)
        return options


def _subscription_reviews() -> Iterator[IntervalJob]:
    seconds = job_settings.review_subscriptions_interval
    stagger = int(seconds / 4)
    for index, (job_id, run) in enumerate((
        ("expire_users", expire_users_job),
        ("limit_users", limit_users_job),
        ("usage_percent_notification", usage_percent_notification_job),
        ("days_left_notification", days_left_notification_job),
    )):
        yield IntervalJob(job_id, run, seconds, start_after_seconds=index * stagger)


def _product_jobs() -> Iterator[IntervalJob]:
    if subscription_env_settings.clients_limit > 0:
        yield IntervalJob("cleanup_subscription_updates", cleanup_subscription_updates,
                          job_settings.cleanup_subscription_updates_interval, coalesce=None)
    yield IntervalJob("retry_device_webhooks", retry_due_device_events, 30, misfire_grace_time=60)
    yield IntervalJob("remove_expired_subscriptions", remove_expired_subscriptions,
                      job_settings.remove_expired_subscriptions_interval)
    yield IntervalJob("reset_subscription_data_usage", reset_data_usage,
                      job_settings.reset_subscription_data_usage_interval, start_after_seconds=60)
    yield IntervalJob("limit_admins", limit_admins_job, job_settings.review_admin_limits_interval, start_after_seconds=0)
    yield from _subscription_reviews()
    yield IntervalJob("retry_subscription_reconcile", retry_subscription_reconcile, 5, misfire_grace_time=60)
    yield IntervalJob("retry_xray_tls_refresh", retry_xray_tls_refresh, 5, misfire_grace_time=60)
    yield IntervalJob("send_notifications", send_notifications, job_settings.send_notifications_interval)
    yield IntervalJob("delete_expired_notification_reminders", delete_expired_reminders, 6 * 3600,
                      max_instances=None, coalesce=None, start_after_seconds=5 * 60)


def register_product_jobs(scheduler: JobRegistry, *, boot: datetime) -> None:
    """Register missing jobs without rephasing registrations preserved across shutdown."""
    for job in _product_jobs():
        if scheduler.get_job(job.id) is None:
            scheduler.add_job(job.run, "interval", **job.options(boot))
