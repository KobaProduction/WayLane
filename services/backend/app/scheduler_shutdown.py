"""Deadline and cancellation handling for the application shutdown lanes."""

import asyncio
import logging
from collections.abc import Callable, Coroutine
from typing import Any

logger = logging.getLogger(__name__)
_CANCELLATION_RESERVE = 0.75


def remaining(deadline: float) -> float:
    return max(0.0, deadline - asyncio.get_running_loop().time())


def _observe_late_result(task: asyncio.Task) -> None:
    if not task.cancelled() and (error := task.exception()) is not None:
        logger.warning("Background shutdown task later failed (%s)", type(error).__name__)


async def cancel_until(task: asyncio.Task, deadline: float, description: str) -> None:
    if not task.done():
        task.cancel()
        await asyncio.wait((task,), timeout=remaining(deadline))
    if task.done():
        # Consume exceptions without embedding task payloads in the shutdown log.
        _observe_late_result(task)
    else:
        task.add_done_callback(_observe_late_result)
        logger.warning("%s did not settle by the shutdown deadline", description)


async def finish_until(operation: Callable[[], Coroutine[Any, Any, None]], deadline: float, description: str) -> None:
    task = asyncio.create_task(operation())
    try:
        # Even with no blocking budget left, give the owned cleanup one loop turn.
        await asyncio.sleep(0)
        timeout = remaining(deadline)
        reserve = min(_CANCELLATION_RESERVE, timeout / 2)
        if not task.done():
            await asyncio.wait((task,), timeout=timeout - reserve)
        if task.done():
            await task
        else:
            logger.warning("%s exceeded its shutdown budget", description)
    finally:
        if not task.done():
            await cancel_until(task, deadline, description)


async def _report_drain_outcome(delivery: asyncio.Task, leadership_lost: asyncio.Event) -> None:
    if not delivery.done():
        if leadership_lost.is_set():
            logger.warning("Final webhook drain cancelled on scheduler leadership loss")
        else:
            logger.warning("Final webhook drain did not complete within the shutdown budget")
        return
    try:
        await delivery
    except Exception as exc:
        logger.warning("Final webhook drain failed (%s)", type(exc).__name__)


async def drain_owned_webhooks(
    flush: Callable[[], Coroutine[Any, Any, None]], *, owns_lease: Callable[[], bool],
    leadership_lost: asyncio.Event, deadline: float,
) -> None:
    if not owns_lease() or leadership_lost.is_set() or remaining(deadline) <= 0:
        return

    async def own_flush():
        if owns_lease() and not leadership_lost.is_set():
            await flush()

    delivery = asyncio.create_task(own_flush())
    losing_lease = asyncio.create_task(leadership_lost.wait())
    try:
        timeout = remaining(deadline)
        reserve = min(_CANCELLATION_RESERVE, timeout / 2)
        await asyncio.wait((delivery, losing_lease), timeout=timeout - reserve, return_when=asyncio.FIRST_COMPLETED)
        await _report_drain_outcome(delivery, leadership_lost)
    finally:
        losing_lease.cancel()
        await asyncio.gather(losing_lease, return_exceptions=True)
        if not delivery.done():
            await cancel_until(delivery, deadline, "Final webhook drain")
