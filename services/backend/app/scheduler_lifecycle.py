"""Adapt process-owned scheduling and leadership to one ASGI lifespan."""

import asyncio
from datetime import UTC, datetime

from apscheduler.schedulers.base import STATE_PAUSED

from app._scheduler_instance import shutdown_preserving_jobs
from app.jobs import send_notifications
from app.jobs.registration import register_product_jobs
from app.lifecycle import on_shutdown
from app.nats import leader
from app.notification_delivery.adapters.queue_manager import shutdown_webhook_queue
from app.scheduler import scheduler
from app.scheduler_shutdown import cancel_until, drain_owned_webhooks, finish_until


class SchedulerLifecycle:
    def __init__(self) -> None:
        self._schedule_anchor = datetime.now(UTC)
        self._reclaim_task: asyncio.Task | None = None
        self._shutdown_loss: asyncio.Event | None = None
        self._drain_notifications = send_notifications.send_pending_notifications_before_shutdown

    def _resume_jobs(self) -> None:
        if self._shutdown_loss is not None:
            return
        if scheduler.state == STATE_PAUSED:
            scheduler.resume()
        elif not scheduler.running:
            scheduler.start()

    async def _reclaim_leadership(self) -> None:
        while True:
            await asyncio.sleep(leader.HEARTBEAT_INTERVAL)
            if leader.is_job_leader():
                return
            if await leader.start_job_leader():
                self._resume_jobs()
                return

    def _ensure_reclaim_task(self) -> None:
        if self._shutdown_loss is not None:
            return
        if self._reclaim_task is not None and not self._reclaim_task.done():
            return
        self._reclaim_task = asyncio.create_task(self._reclaim_leadership())

    async def _cancel_reclaim_task(self, deadline: float) -> None:
        task, self._reclaim_task = self._reclaim_task, None
        if task is not None:
            await cancel_until(task, deadline, "Scheduler leadership reclaim")

    @staticmethod
    def _pause_jobs() -> None:
        if scheduler.running and scheduler.state != STATE_PAUSED:
            scheduler.pause()

    async def _lose_leadership(self) -> None:
        self._pause_jobs()
        if self._shutdown_loss is not None:
            self._shutdown_loss.set()
        else:
            self._ensure_reclaim_task()

    async def start(self) -> None:
        register_product_jobs(scheduler, boot=self._schedule_anchor)
        # Preserve the standalone hook API without side effects on a job import.
        on_shutdown(self._drain_notifications)
        on_shutdown(shutdown_webhook_queue)
        leader.set_on_leadership_lost(self._lose_leadership)
        if await leader.start_job_leader():
            scheduler.start()
        elif leader.needs_job_leader():
            self._ensure_reclaim_task()

    async def _quiesce(self, started_at: float, *, ready: bool) -> None:
        self._pause_jobs()
        await self._cancel_reclaim_task(started_at + 0.5)
        settled = await shutdown_preserving_jobs(started_at + 5.0)
        if settled and ready:
            await drain_owned_webhooks(
                self._drain_notifications,
                owns_lease=leader.is_job_leader,
                leadership_lost=self._shutdown_loss,
                deadline=started_at + 9.0,
            )

    async def stop(self, *, lifespan_ready: bool = False) -> None:
        self._shutdown_loss = asyncio.Event()
        started_at = asyncio.get_running_loop().time()
        try:
            await self._quiesce(started_at, ready=lifespan_ready)
        finally:
            leader.remove_on_leadership_lost(self._lose_leadership)
            try:
                await finish_until(leader.stop_job_leader, started_at + 10.0, "Scheduler leadership release")
            finally:
                self._shutdown_loss = None
