"""Scheduler composition is explicit and can be verified without running jobs."""

import os
import subprocess
import sys
import textwrap
from datetime import UTC, datetime, timedelta
from inspect import iscoroutinefunction
from pathlib import Path

import pytest

from app.jobs.registration import register_product_jobs
from config import job_settings, subscription_env_settings

BACKEND = Path(__file__).resolve().parents[1]


def test_importing_job_modules_does_not_create_scheduler_even_on_scheduler_role():
    probe = textwrap.dedent("""
        import sys
        from app.lifecycle import shutdown_functions
        from app.jobs import review_subscriptions, send_notifications
        assert review_subscriptions.expire_users_job
        assert send_notifications.send_pending_notifications_before_shutdown
        assert "app._scheduler_instance" not in sys.modules
        assert send_notifications.send_pending_notifications_before_shutdown not in shutdown_functions
        assert all(callback.__name__ != 'shutdown_webhook_queue' for callback in shutdown_functions)
    """)
    env = {**os.environ, "ROLE": "scheduler", "NATS_ENABLED": "false"}
    subprocess.run([sys.executable, "-B", "-c", probe], cwd=BACKEND, env=env, check=True, timeout=30)


class PendingRegistry:
    """Track pending registrations without starting a scheduler or invoking a job."""

    def __init__(self) -> None:
        self.jobs = {}

    def get_job(self, job_id):
        return self.jobs.get(job_id)

    def add_job(self, func, trigger, **options):
        assert trigger == "interval" and options["replace_existing"]
        assert iscoroutinefunction(func)
        job_id = options["id"]
        assert job_id not in self.jobs
        self.jobs[job_id] = (func.__name__, options)


def test_repeated_boot_keeps_exact_job_options_and_original_start_dates(monkeypatch):
    monkeypatch.setattr(subscription_env_settings, "clients_limit", 10)
    monkeypatch.setattr(job_settings, "review_subscriptions_interval", 31)
    boot = datetime(2026, 12, 18, tzinfo=UTC)
    registry = PendingRegistry()
    register_product_jobs(registry, boot=boot)
    first = registry.jobs.copy()
    register_product_jobs(registry, boot=boot + timedelta(days=1))
    assert registry.jobs == first
    assert {job_id: _job_details(value, boot) for job_id, value in first.items()} == _preserved_schedule()


def _job_details(value, boot):
    name, options = value
    date = options.get("start_date")
    return (name, options["seconds"], options.get("max_instances"), options.get("coalesce"),
            options.get("misfire_grace_time"), (date - boot).total_seconds() if date is not None else None)


def _preserved_schedule():
    return {
        "cleanup_subscription_updates": ("cleanup_subscription_updates", job_settings.cleanup_subscription_updates_interval, 1, None, None, None),
        "retry_device_webhooks": ("retry_due_device_events", 30, 1, True, 60, None),
        "remove_expired_subscriptions": ("remove_expired_subscriptions", job_settings.remove_expired_subscriptions_interval, 1, True, None, None),
        "reset_subscription_data_usage": ("reset_data_usage", job_settings.reset_subscription_data_usage_interval, 1, True, None, 60),
        "limit_admins": ("limit_admins_job", job_settings.review_admin_limits_interval, 1, True, None, 0),
        "expire_users": ("expire_users_job", 31, 1, True, None, 0),
        "limit_users": ("limit_users_job", 31, 1, True, None, 7),
        "usage_percent_notification": ("usage_percent_notification_job", 31, 1, True, None, 14),
        "days_left_notification": ("days_left_notification_job", 31, 1, True, None, 21),
        "retry_subscription_reconcile": ("retry_subscription_reconcile", 5, 1, True, 60, None),
        "retry_xray_tls_refresh": ("retry_xray_tls_refresh", 5, 1, True, 60, None),
        "send_notifications": ("send_notifications", job_settings.send_notifications_interval, 1, True, None, None),
        "delete_expired_notification_reminders": ("delete_expired_reminders", 21600, None, None, None, 300),
    }


@pytest.mark.parametrize("limit", [0, -1])
def test_cleanup_stays_disabled_when_client_limit_is_not_positive(monkeypatch, limit):
    monkeypatch.setattr(subscription_env_settings, "clients_limit", limit)
    registry = PendingRegistry()
    register_product_jobs(registry, boot=datetime(2026, 12, 18, tzinfo=UTC))
    assert "cleanup_subscription_updates" not in registry.jobs
    assert len(registry.jobs) == 12
