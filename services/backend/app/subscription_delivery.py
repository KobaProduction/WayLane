"""Compatibility entry points for UUID-first autonomous Node reconciliation."""

import asyncio
import logging
from collections.abc import Sequence

from app.subscription.adapters.node_delivery import (
    DeliveryMetrics,
    SqlNodeSubscriptionReconcile,
    default_session,
    node_payload_signature as _node_payload_signature,
)
from app.subscription.application.node_delivery import dispatch_committed_batch, reconcile_current

logger = logging.getLogger(__name__)

# Keep session and signature injection seams used by the ASGI/WSS fixtures.
GetDB = default_session
node_payload_signature = _node_payload_signature
_pending_reconciles: set[asyncio.Task] = set()


async def reconcile_subscriptions() -> int:
    """Queue at most one new desired generation per opted-in autonomous Node."""
    return await reconcile_current(SqlNodeSubscriptionReconcile(GetDB), DeliveryMetrics())


async def sync_subscription_access(_: object) -> None:
    """Synchronous API boundary after the commercial transaction commits."""
    await reconcile_subscriptions()


async def _notify_after_commit() -> None:
    try:
        await reconcile_subscriptions()
    except Exception:
        logger.exception("Autonomous Node admission reconcile failed")


def _schedule_reconcile() -> None:
    task = asyncio.create_task(_notify_after_commit())
    _pending_reconciles.add(task)
    task.add_done_callback(_pending_reconciles.discard)


async def sync_subscription(_: object) -> None:
    _schedule_reconcile()


async def remove_subscription(_subscription) -> None:
    _schedule_reconcile()


async def remove_subscription_awaited(_subscription) -> None:
    await reconcile_subscriptions()


async def sync_subscriptions(
    subscriptions: Sequence[object],
    *,
    await_dispatch: bool = False,
) -> None:
    await dispatch_committed_batch(
        has_members=bool(subscriptions), await_dispatch=await_dispatch,
        inline=reconcile_subscriptions, background=_schedule_reconcile,
    )


async def remove_subscriptions(
    subscriptions: Sequence[object],
    *,
    await_dispatch: bool = False,
) -> None:
    await sync_subscriptions(subscriptions, await_dispatch=await_dispatch)
