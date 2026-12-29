"""Import and real ASGI lifespan regression checks; external effects are explicit test adapters."""

import os
import subprocess
import sys
from pathlib import Path
from unittest.mock import AsyncMock

import pytest
from fastapi.testclient import TestClient

import dashboard
from app import app_factory
from app.core_runtime.adapters import registry as manager
from app.host_rendering.adapters import runtime as hosts
from app.lifecycle import Lifecycle
from app.nats import leader, scheduler_rpc
from app.notification_delivery.adapters import queue_manager
from app.subscription_update_history.adapters import runtime as sub_update_buffer
from config import nats_settings, runtime_settings, server_settings
from tests.database import isolated_url

BACKEND = Path(__file__).resolve().parents[1]


@pytest.mark.parametrize("first", ["adapter", "routers"])
def test_node_observability_imports_in_both_orders_without_implicitly_importing_http(first):
    scripts = {
        "adapter": "from app.node_observability.adapters import SQLObservations\n"
        "assert 'app.routers' not in sys.modules\n"
        "from app.routers import api_router\n",
        "routers": "from app.routers import api_router\n"
        "from app.node_observability.adapters import SQLObservations\n",
    }
    env = {
        **os.environ,
        "ROLE": "all-in-one",
        "NATS_ENABLED": "false",
        "OTEL_SDK_DISABLED": "true",
        "UVICORN_WORKERS": "1",
        "DATABASE_URL": isolated_url(),
        "SQLALCHEMY_DATABASE_URL": isolated_url(),
    }
    subprocess.run(
        [sys.executable, "-B", "-c", "import sys\n" + scripts[first]],
        cwd=BACKEND,
        env=env,
        check=True,
        timeout=30,
    )


@pytest.mark.asyncio
async def test_partial_startup_releases_only_attempted_resources_and_does_not_mask_primary_error():
    calls = []

    async def acquired():
        calls.append("acquired")

    async def stop_acquired():
        calls.append("stop-acquired")
        raise LookupError("cleanup failed")

    async def failing_start():
        calls.append("partial")
        raise ValueError("startup failed")

    async def stop_partial():
        calls.append("stop-partial")

    async def not_started():
        calls.append("not-started")

    async def stop_unowned():
        calls.append("stop-unowned")

    plan = Lifecycle()
    plan.resource(acquired, stop_acquired)
    plan.resource(failing_start, stop_partial)
    plan.resource(not_started, stop_unowned)
    with pytest.raises(BaseExceptionGroup) as error:
        async with plan.lifespan(object()):
            pytest.fail("A failed startup cannot yield")
    assert [str(e) for e in error.value.exceptions] == ["startup failed", "cleanup failed"]
    assert calls == ["acquired", "partial", "stop-acquired", "stop-partial"]


@pytest.mark.asyncio
async def test_cleanup_runs_on_lifespan_context_exception():
    start, stop = AsyncMock(), AsyncMock()
    plan = Lifecycle()
    plan.resource(start, stop)
    with pytest.raises(ValueError, match="within lifespan"):
        async with plan.lifespan(object()):
            raise ValueError("within lifespan")
    start.assert_awaited_once()
    stop.assert_awaited_once()


@pytest.fixture
def effects(monkeypatch):
    from app.jobs import send_notifications
    from app.observability import runtime
    from app.scheduler import scheduler

    calls = []
    monkeypatch.setattr(runtime_settings, "debug", False)
    monkeypatch.setattr(server_settings, "workers", 1)
    monkeypatch.setattr(nats_settings, "enabled", False)

    def stub(owner, attr, event):
        async def hook():
            calls.append(event)

        monkeypatch.setattr(owner, attr, hook)

    pairs = [
        (runtime, "configure_direct_otlp", "otlp-start"),
        (runtime, "flush_and_shutdown_direct_otlp", "otlp-stop"),
        (manager, "init_core_manager", "core-start"),
        (manager, "shutdown_core_manager", "core-stop"),
        (sub_update_buffer, "start_sub_update_flusher", "buffer-start"),
        (sub_update_buffer, "stop_sub_update_flusher", "buffer-stop"),
        (hosts, "initialize_hosts", "hosts-start"),
        (hosts, "shutdown_hosts", "hosts-stop"),
        (scheduler_rpc, "start_scheduler_rpc", "rpc-start"),
        (scheduler_rpc, "stop_scheduler_rpc", "rpc-stop"),
        (app_factory.router, "start", "router-start"),
        (app_factory.router, "stop", "router-stop"),
        (queue_manager, "initialize_queues", "queue-start"),
        (queue_manager, "shutdown_webhook_queue", "queue-stop"),
        (leader, "stop_job_leader", "leader-stop"),
        (send_notifications, "send_pending_notifications_before_shutdown", "webhook-flush"),
    ]
    for owner, attr, event in pairs:
        stub(owner, attr, event)

    async def lead():
        calls.append("leader-start")
        return True

    monkeypatch.setattr(leader, "start_job_leader", lead)
    monkeypatch.setattr(leader, "is_job_leader", lambda: True)
    monkeypatch.setattr(scheduler, "start", lambda: calls.append("scheduler-start"))
    monkeypatch.setattr(dashboard, "run_build", lambda app: calls.append(app.title))
    return calls


START = [
    "otlp-start", "core-start", "buffer-start", "hosts-start", "WayLane API",
    "rpc-start", "router-start", "queue-start", "leader-start", "scheduler-start",
]
STOP = [
    "webhook-flush", "leader-stop", "core-stop", "buffer-stop", "hosts-stop",
    "rpc-stop", "router-stop", "queue-stop", "otlp-stop",
]


def test_two_actual_apps_own_their_lifespan_and_do_not_register_duplicate_callbacks(effects):
    before = len(leader._on_leadership_lost)
    first, second = app_factory.create_app(), app_factory.create_app()
    assert first.state.lifecycle is not second.state.lifecycle
    assert len(leader._on_leadership_lost) == before
    for app in (first, second):
        with TestClient(app) as http:
            assert http.get("/health").status_code == 200
            assert len(leader._on_leadership_lost) == before + 1
        assert effects[-(len(START) + len(STOP)):] == [*START, *STOP]
        assert len(leader._on_leadership_lost) == before
    assert effects == [*START, *STOP, *START, *STOP]


def test_standby_lifespan_never_final_flushes_webhooks(effects, monkeypatch):
    monkeypatch.setattr(leader, "is_job_leader", lambda: False)
    with TestClient(app_factory.create_app()):
        assert effects == START
    assert effects == [*START, *(event for event in STOP if event != "webhook-flush")]


def test_second_live_app_cannot_release_first_apps_process_owned_resources(effects):
    first, second = app_factory.create_app(), app_factory.create_app()
    with TestClient(first):
        with pytest.raises(RuntimeError, match="Only one WayLane runtime"), TestClient(second):
            pytest.fail("Overlapping runtime must not start")
        assert effects == START
    assert effects == [*START, *STOP]


def test_real_local_scheduler_preserves_product_jobs_across_two_lifespans(effects, monkeypatch):
    from apscheduler.schedulers.asyncio import AsyncIOScheduler

    from app.scheduler import scheduler

    # Exercise the actual scheduler and its memory job store, without running jobs.
    monkeypatch.setattr(scheduler, "start", lambda: AsyncIOScheduler.start(scheduler, paused=True))

    def registrations():
        return {job.id: (str(job.trigger), job.next_run_time, job.max_instances) for job in scheduler.get_jobs()}

    first, second = app_factory.create_app(), app_factory.create_app()
    with TestClient(first):
        scheduled = registrations()
        assert "send_notifications" in scheduled
    assert not scheduler.running
    with TestClient(second):
        assert registrations() == scheduled
    assert not scheduler.running


def test_a_failed_later_startup_releases_the_dashboard_debug_children(effects, monkeypatch):
    monkeypatch.setattr(runtime_settings, "debug", True)

    def fake_dev():
        effects.append("dashboard-dev-start")
        return lambda: effects.append("dashboard-dev-stop")

    async def fail_queue():
        effects.append("queue-start")
        raise RuntimeError("failed queue startup")

    monkeypatch.setattr(dashboard, "run_dev", fake_dev)
    monkeypatch.setattr(queue_manager, "initialize_queues", fail_queue)

    with pytest.raises(RuntimeError, match="failed queue startup"), TestClient(app_factory.create_app()):
        pytest.fail("A failed startup cannot yield")
    assert effects.count("dashboard-dev-start") == effects.count("dashboard-dev-stop") == 1
    assert "queue-stop" in effects
    assert "leader-start" not in effects
    assert "webhook-flush" not in effects
