"""Created on the first explicit scheduler access, not on import of a domain."""

import asyncio
import logging
from functools import wraps
from inspect import iscoroutinefunction

from apscheduler.events import EVENT_SCHEDULER_SHUTDOWN
from apscheduler.schedulers.asyncio import AsyncIOScheduler
from apscheduler.schedulers.base import STATE_PAUSED

logger = logging.getLogger(__name__)
_JOB_GRACE_SECONDS = 3.0


class _RuntimeScheduler(AsyncIOScheduler):
    """Track our running coroutine jobs without accessing executor internals."""

    def __init__(self, **options):
        super().__init__(**options)
        self._active_jobs: set[asyncio.Task] = set()

    def add_job(self, func, *args, **options):
        if iscoroutinefunction(func) and getattr(func, "_waylane_scheduler_owner", None) is not self:
            original = func

            @wraps(original)
            async def tracked(*job_args, **job_options):
                task = asyncio.current_task()
                self._active_jobs.add(task)
                try:
                    return await original(*job_args, **job_options)
                finally:
                    self._active_jobs.discard(task)

            tracked._waylane_scheduler_owner = self
            func = tracked
        return super().add_job(func, *args, **options)

    def running_jobs(self) -> set[asyncio.Task]:
        return {task for task in self._active_jobs if not task.done()}


scheduler = _RuntimeScheduler(job_defaults={"max_instances": 30}, timezone="UTC")


def _job_registrations() -> list[dict]:
    return [
        {
            "func": job.func,
            "trigger": job.trigger,
            "id": job.id,
            "name": job.name,
            "args": job.args,
            "kwargs": job.kwargs,
            "executor": job.executor,
            "misfire_grace_time": job.misfire_grace_time,
            "coalesce": job.coalesce,
            "max_instances": job.max_instances,
            "next_run_time": job.next_run_time,
        }
        for job in scheduler.get_jobs()
    ]


async def _let_running_jobs_finish(deadline: float) -> set[asyncio.Task]:
    if scheduler.state != STATE_PAUSED:
        scheduler.pause()
    # Submitted coroutines have to enter their tracked wrapper first.
    await asyncio.sleep(0)
    active = scheduler.running_jobs()
    if not active:
        return active
    budget = max(0.0, deadline - asyncio.get_running_loop().time())
    _, pending = await asyncio.wait(active, timeout=min(_JOB_GRACE_SECONDS, budget / 2))
    return pending


async def _await_shutdown_event(stopped: asyncio.Event, deadline: float) -> None:
    if stopped.is_set() or deadline <= asyncio.get_running_loop().time():
        return
    try:
        async with asyncio.timeout_at(deadline):
            await stopped.wait()
    except TimeoutError:
        pass


async def _settle_cancelled_jobs(active: set[asyncio.Task], deadline: float) -> set[asyncio.Task]:
    if not active:
        return active
    budget = max(0.0, deadline - asyncio.get_running_loop().time())
    _, pending = await asyncio.wait(active, timeout=budget)
    if pending:
        logger.warning("Scheduler shutdown left %d job(s) unsettled after cancellation", len(pending))
    return pending


async def _stop_and_settle(active: set[asyncio.Task], deadline: float) -> tuple[bool, set[asyncio.Task]]:
    stopped = asyncio.Event()

    def mark_stopped(_event):
        stopped.set()

    scheduler.add_listener(mark_stopped, EVENT_SCHEDULER_SHUTDOWN)
    try:
        # The shutdown event alone does not await coroutine finalizers.
        scheduler.shutdown(wait=False)
        await asyncio.sleep(0)
        await _await_shutdown_event(stopped, deadline)
        pending = await _settle_cancelled_jobs(active, deadline)
    finally:
        scheduler.remove_listener(mark_stopped)
    return stopped.is_set(), pending


async def shutdown_preserving_jobs(deadline: float) -> bool:
    """Pause picks, give existing jobs a grace period, then settle cancellation."""
    if not scheduler.running:
        return not scheduler.running_jobs()
    active = await _let_running_jobs_finish(deadline)
    # The memory store clears on stop, but module imports will not run again.
    registrations = _job_registrations()
    stopped, pending = await _stop_and_settle(active, deadline)
    if not stopped:
        logger.warning("Scheduler did not report shutdown within the deadline")
        return False
    for registration in registrations:
        scheduler.add_job(**registration, replace_existing=True)
    return not pending
