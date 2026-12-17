"""Buffer public subscription-update writes so GET /sub stays read-mostly.

Each process keeps an in-memory queue and flushes on size, a short interval
(every worker, not just the scheduler), shutdown, and before admin reads.
"""

import asyncio
from datetime import UTC, datetime as dt
from uuid import UUID

from app.db import GetDB
from app.lifecycle import on_shutdown, on_startup
from app.observability.adapters.logging import get_logger
from app.subscription_update_history.adapters import LockedUpdateBuffer, SqlSubscriptionHistory, storage_field_bounds
from app.subscription_update_history.application import drain_updates
from app.subscription_update_history.domain import bounded_update
from config import runtime_settings

logger = get_logger("sub-update-buffer")

FLUSH_INTERVAL_SECONDS = 2.0
FLUSH_BATCH_SIZE = 100
_MAX_BUFFER = 50_000

_bounds = storage_field_bounds()
_buffer = LockedUpdateBuffer()
_flush_task: asyncio.Task | None = None


def pending_count() -> int:
    return _buffer.pending_count()


async def reset_user_sub_update_buffer() -> None:
    """Drop queued rows without writing. Tests only."""
    await _buffer.clear()


async def queue_user_sub_update(
    subscription_uuid: UUID, user_agent: str, ip: str | None = None, hwid: str | None = None
) -> None:
    """Enqueue a subscription-update row; may kick a background flush."""
    record = bounded_update(subscription_uuid, user_agent, ip, hwid, dt.now(UTC), _bounds)
    admission = await _buffer.admit(record, threshold=FLUSH_BATCH_SIZE, capacity=_MAX_BUFFER)
    if admission.dropped:
        logger.warning("Dropped %s buffered subscription updates; buffer full", admission.dropped)
    if admission.should_flush:
        asyncio.create_task(flush_user_sub_updates(), name="sub_update_flush")


def _report_flush_failure(count: int) -> None:
    logger.exception("Failed to flush %s buffered subscription updates", count)


async def flush_user_sub_updates() -> int:
    """Persist queued rows. Concurrent callers wait, then drain anything left."""
    return await drain_updates(
        _buffer, SqlSubscriptionHistory(GetDB), batch_size=lambda: FLUSH_BATCH_SIZE, capacity=lambda: _MAX_BUFFER,
        report_failure=_report_flush_failure,
    )


async def _flush_loop() -> None:
    while True:
        await asyncio.sleep(FLUSH_INTERVAL_SECONDS)
        try:
            await flush_user_sub_updates()
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.exception("Periodic subscription-update flush failed")


@on_startup
async def start_sub_update_flusher() -> None:
    global _flush_task
    if not runtime_settings.role.runs_panel:
        return
    if _flush_task is not None and not _flush_task.done():
        return
    _flush_task = asyncio.create_task(_flush_loop(), name="sub_update_flush_loop")


@on_shutdown
async def stop_sub_update_flusher() -> None:
    global _flush_task
    if _flush_task is not None:
        _flush_task.cancel()
        try:
            await _flush_task
        except asyncio.CancelledError:
            pass
        _flush_task = None
    try:
        await flush_user_sub_updates()
    except Exception:
        logger.exception("Final subscription-update flush failed")
