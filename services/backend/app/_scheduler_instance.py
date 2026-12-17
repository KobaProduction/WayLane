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


async def shutdown_preserving_jobs(deadline: float) -> bool:
    """Pause picks, give existing jobs a grace period, then settle cancellation."""
    if not scheduler.running:
        return not scheduler.running_jobs()
    clock = asyncio.get_running_loop().time
    if scheduler.state != STATE_PAUSED:
        scheduler.pause()
    # Let jobs already submitted to the event loop enter their tracked wrapper.
    await asyncio.sleep(0)
    active = scheduler.running_jobs()
    if active:
        grace = min(_JOB_GRACE_SECONDS, max(0.0, deadline - clock()) / 2)
        _, active = await asyncio.wait(active, timeout=grace)

    # The default memory job store is cleared by shutdown; module imports do not rerun.
    registrations = _job_registrations()
    stopped = asyncio.Event()

    def mark_stopped(_event):
        stopped.set()

    scheduler.add_listener(mark_stopped, EVENT_SCHEDULER_SHUTDOWN)
    try:
        # AsyncIOScheduler's shutdown event alone does not await coroutine finalizers.
        scheduler.shutdown(wait=False)
        await asyncio.sleep(0)
        if not stopped.is_set() and deadline > clock():
            try:
                async with asyncio.timeout_at(deadline):
                    await stopped.wait()
            except TimeoutError:
                pass
        if active:
            _, active = await asyncio.wait(active, timeout=max(0.0, deadline - clock()))
        if active:
            logger.warning("Scheduler shutdown left %d job(s) unsettled after cancellation", len(active))
    finally:
        scheduler.remove_listener(mark_stopped)

    if not stopped.is_set():
        logger.warning("Scheduler did not report shutdown within the deadline")
        return False
    for registration in registrations:
        scheduler.add_job(**registration, replace_existing=True)
    return not active
