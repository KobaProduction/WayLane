"""Headless split-role startup and quiescence through the real worker entry point."""

import asyncio
import os
import signal
import subprocess
import sys
from pathlib import Path

import pytest

from tests.database import isolated_url

BACKEND = Path(__file__).resolve().parents[1]


def test_split_worker_uses_the_app_plan_once_with_no_panel():
    env = {
        **os.environ,
        "ROLE": "backend",
        "NATS_ENABLED": "false",
        "OTEL_SDK_DISABLED": "true",
        "OTLP_ENDPOINT": "",
        "OTLP_BEARER_TOKEN": "",
        "UVICORN_WORKERS": "1",
        "DATABASE_URL": isolated_url(),
        "SQLALCHEMY_DATABASE_URL": isolated_url(),
    }
    # Warm job imports under the backend role before the worker changes it.
    probe = f"import runpy; runpy.run_path({str(Path(__file__).resolve())!r}, run_name='__main__')"
    subprocess.run([sys.executable, "-B", "-c", probe], cwd=BACKEND, env=env, check=True, timeout=30)


async def _run_worker():
    from apscheduler.schedulers.asyncio import AsyncIOScheduler

    from app import app_factory, lifecycle
    from app.core_runtime.adapters import registry as manager
    from app.jobs import send_notifications
    from app.nats import leader, scheduler_rpc
    from app.notification_delivery.adapters import queue_manager
    from app.observability import runtime
    from app.scheduler import scheduler
    from app.subscription_update_history.adapters import runtime as sub_update_buffer
    from role import Role

    calls = []

    def require_nats(split_role):
        assert split_role
        calls.append("nats-guard")

    async def lead():
        calls.append("leader-start")
        return True

    def start():
        calls.append("scheduler-start")
        # Use the actual memory scheduler without picking any real product work.
        AsyncIOScheduler.start(scheduler, paused=True)
        for job_id in ("retry_core_tls_refresh", "send_notifications"):
            assert sum(job.id == job_id for job in scheduler.get_jobs()) == 1

    async def drain():
        assert not scheduler.running
        calls.append("webhook-flush")

    async def reject_compatibility_runtime():
        pytest.fail("Worker bypassed the app-owned lifecycle")

    def capture_signal(signum, callback):
        if signum == signal.SIGTERM:
            asyncio.get_running_loop().call_soon(callback)

    with pytest.MonkeyPatch.context() as patch:
        def record(owner, name, event):
            async def hook():
                calls.append(event)

            patch.setattr(owner, name, hook)

        patch.setattr(app_factory, "require_nats_if_multiworker", require_nats)
        patch.setattr(leader, "start_job_leader", lead)
        patch.setattr(leader, "is_job_leader", lambda: True)
        patch.setattr(scheduler, "start", start)
        patch.setattr(send_notifications, "send_notifications", drain)
        patch.setattr(asyncio.get_running_loop(), "add_signal_handler", capture_signal)
        for owner, name, event in [
            (runtime, "configure_direct_otlp", "otlp-start"),
            (runtime, "flush_and_shutdown_direct_otlp", "otlp-stop"),
            (scheduler_rpc, "start_scheduler_rpc", "rpc-start"),
            (scheduler_rpc, "stop_scheduler_rpc", "rpc-stop"),
            (app_factory.router, "start", "router-start"),
            (app_factory.router, "stop", "router-stop"),
            (queue_manager, "initialize_queues", "queue-start"),
            (queue_manager, "shutdown_webhook_queue", "queue-stop"),
            (sub_update_buffer, "start_sub_update_flusher", "buffer-start"),
            (sub_update_buffer, "stop_sub_update_flusher", "buffer-stop"),
            (manager, "init_core_manager", "core-start"),
            (manager, "shutdown_core_manager", "core-stop"),
            (leader, "stop_job_leader", "leader-stop"),
        ]:
            record(owner, name, event)

        import scheduler_worker

        assert scheduler_worker.runtime_settings.role is Role.SCHEDULER
        assert not scheduler.get_jobs()
        assert not scheduler_worker.app.openapi()["paths"]
        patch.setattr(lifecycle, "startup_functions", [reject_compatibility_runtime])
        patch.setattr(lifecycle, "shutdown_functions", [])
        await asyncio.wait_for(scheduler_worker.main(), timeout=3)

    assert not scheduler.running
    assert calls == [
        "nats-guard", "otlp-start", "rpc-start", "router-start", "queue-start", "leader-start",
        "scheduler-start", "buffer-start", "core-start", "webhook-flush", "leader-stop",
        "rpc-stop", "router-stop", "buffer-stop", "core-stop", "queue-stop", "otlp-stop",
    ]


if __name__ == "__main__":
    asyncio.run(_run_worker())
