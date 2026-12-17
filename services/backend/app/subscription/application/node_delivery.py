from collections.abc import Awaitable, Callable

from app.subscription.ports.node_delivery import ReconcileGateway, ReconcileMetrics


async def reconcile_current(gateway: ReconcileGateway, metrics: ReconcileMetrics) -> int:
    started = metrics.elapsed_clock()
    try:
        targets = await gateway.enqueue_current()
    except Exception:
        metrics.failed(int((metrics.elapsed_clock() - started) * 1000))
        raise
    metrics.completed(targets, int((metrics.elapsed_clock() - started) * 1000))
    return targets


async def dispatch_committed_batch(
    *, has_members: bool, await_dispatch: bool, inline: Callable[[], Awaitable[int]], background: Callable[[], None]
) -> None:
    if not has_members:
        return
    if await_dispatch:
        await inline()
    else:
        background()
