"""Offline shutdown timing, owner fencing and job-finalizer regression checks."""

import asyncio
from types import SimpleNamespace

import pytest

from app import _scheduler_instance as scheduler_runtime
from app.nats import leader
from app.notification_delivery.adapters.nats_queue import NotificationDelivery
from app.scheduler_shutdown import drain_owned_webhooks, finish_until


async def wait(event):
    await asyncio.wait_for(event.wait(), timeout=1)


@pytest.fixture
def local_scheduler(monkeypatch):
    scheduler = scheduler_runtime._RuntimeScheduler(timezone="UTC")
    monkeypatch.setattr(scheduler_runtime, "scheduler", scheduler)
    monkeypatch.setattr(scheduler_runtime, "_JOB_GRACE_SECONDS", 0.01)
    return scheduler


async def tracked_job(scheduler, *, release):
    entered, finalizing = asyncio.Event(), asyncio.Event()

    async def work():
        entered.set()
        try:
            await asyncio.Event().wait()
        finally:
            finalizing.set()
            await release.wait()

    scheduler.add_job(work, id="temporary-job")
    scheduler.start()
    await wait(entered)
    return finalizing, scheduler.running_jobs()


@pytest.mark.asyncio
async def test_real_scheduler_waits_for_cancellation_finally(local_scheduler):
    release = asyncio.Event()
    finalizing, active = await tracked_job(local_scheduler, release=release)
    deadline = asyncio.get_running_loop().time() + 0.8
    shutdown = asyncio.create_task(scheduler_runtime.shutdown_preserving_jobs(deadline))
    try:
        await wait(finalizing)
        assert not shutdown.done() and active
        assert not local_scheduler.running
    finally:
        release.set()
    assert await shutdown
    assert all(task.done() for task in active)
    assert not local_scheduler.running_jobs()


@pytest.mark.asyncio
async def test_real_scheduler_reports_stubborn_finalizer_without_extending_deadline(local_scheduler, caplog):
    release = asyncio.Event()
    finalizing, active = await tracked_job(local_scheduler, release=release)
    clock = asyncio.get_running_loop().time
    try:
        assert not await asyncio.wait_for(scheduler_runtime.shutdown_preserving_jobs(clock() + 0.08), timeout=0.5)
        assert finalizing.is_set() and any(not task.done() for task in active)
        assert "job(s) unsettled after cancellation" in caplog.text
    finally:
        release.set()
        await asyncio.gather(*active, return_exceptions=True)


class ReservedNotification(NotificationDelivery):
    def __init__(self):
        super().__init__({})
        self.released = asyncio.Event()

    async def release(self, delay=1):
        await asyncio.sleep(0)
        self.settled = True
        self.released.set()


@pytest.mark.asyncio
@pytest.mark.parametrize("reason", ["leadership", "deadline"])
async def test_interrupted_final_drain_returns_reservation_before_teardown(reason, caplog):
    active = asyncio.Event()
    lost = asyncio.Event()
    reservation = ReservedNotification()

    async def blocked_send():
        async with reservation:
            active.set()
            await asyncio.Event().wait()

    duration = 0.8 if reason == "leadership" else 0.08
    deadline = asyncio.get_running_loop().time() + duration
    drain = asyncio.create_task(drain_owned_webhooks(
        blocked_send, owns_lease=lambda: not lost.is_set(), leadership_lost=lost, deadline=deadline,
    ))
    await wait(active)
    if reason == "leadership":
        lost.set()
    await asyncio.wait_for(drain, timeout=1)
    assert reservation.released.is_set() and reservation.settled
    assert ("leadership loss" if reason == "leadership" else "shutdown budget") in caplog.text


@pytest.mark.asyncio
async def test_drain_failure_does_not_log_provider_detail_or_escape_cleanup(caplog):
    async def failing_send():
        raise RuntimeError("synthetic-nonpublic-diagnostic")

    await drain_owned_webhooks(
        failing_send, owns_lease=lambda: True, leadership_lost=asyncio.Event(),
        deadline=asyncio.get_running_loop().time() + 0.8,
    )
    assert "Final webhook drain failed (RuntimeError)" in caplog.text
    assert "synthetic-nonpublic-diagnostic" not in caplog.text


@pytest.mark.asyncio
async def test_expired_budget_and_lost_owner_never_start_final_send():
    async def send():
        pytest.fail("A final send must not begin without current ownership and budget")

    clock = asyncio.get_running_loop().time
    await drain_owned_webhooks(send, owns_lease=lambda: False, leadership_lost=asyncio.Event(), deadline=clock() + 1)
    await drain_owned_webhooks(send, owns_lease=lambda: True, leadership_lost=asyncio.Event(), deadline=clock() - 1)
    lost = asyncio.Event()
    lost.set()
    await drain_owned_webhooks(send, owns_lease=lambda: True, leadership_lost=lost, deadline=clock() + 1)


@pytest.mark.asyncio
async def test_leader_release_budget_detaches_local_authority_and_closes_its_connection(monkeypatch, caplog):
    entered = asyncio.Event()
    closed = asyncio.Event()

    async def blocked_read(*_args):
        entered.set()
        await asyncio.Event().wait()

    async def close():
        closed.set()

    monkeypatch.setattr(leader, "_is_leader", True)
    monkeypatch.setattr(leader, "_token", "synthetic-token")
    monkeypatch.setattr(leader, "_kv", object())
    monkeypatch.setattr(leader, "_nc", SimpleNamespace(close=close))
    monkeypatch.setattr(leader, "_heartbeat_task", None)
    monkeypatch.setattr(leader, "kv_get_json", blocked_read)
    now = asyncio.get_running_loop().time()
    await asyncio.wait_for(finish_until(leader.stop_job_leader, now + 0.12, "Synthetic lease release"), timeout=0.5)
    assert entered.is_set() and closed.is_set()
    assert not leader.is_job_leader() and leader._token is leader._kv is leader._nc is None
    assert "exceeded its shutdown budget" in caplog.text and "synthetic-token" not in caplog.text
