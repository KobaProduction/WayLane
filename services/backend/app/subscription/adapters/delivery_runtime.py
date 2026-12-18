"""Compatibility entry points for UUID-first autonomous Node reconciliation."""

import asyncio
import logging
from collections.abc import Sequence
from datetime import UTC, datetime

from app.subscription.adapters.node_delivery import (
    DeliveryMetrics,
    SqlNodeSubscriptionReconcile,
    default_session,
    node_payload_signature as _node_payload_signature,
)
from app.subscription.adapters.reconcile_intents import SqlReconcileIntents, backoff_failed_page
from app.subscription.application.node_delivery import dispatch_committed_batch, reconcile_current
from app.subscription.application.reconcile_intents import process_deferred_intents, process_reconcile_intents

logger = logging.getLogger("app.subscription_delivery")

# Keep session and signature injection seams used by the ASGI/WSS fixtures.
GetDB = default_session
node_payload_signature = _node_payload_signature
_pending_reconciles: set[asyncio.Task] = set()


async def reconcile_subscriptions() -> int:
    """Queue at most one new desired generation per opted-in autonomous Node."""
    return await reconcile_current(SqlNodeSubscriptionReconcile(GetDB), DeliveryMetrics())


async def sync_subscription_access(_: object) -> None:
    """Attempt a bounded pass over the already-committed commercial refresh intent."""
    async with GetDB() as db:
        store = SqlReconcileIntents(db)
        try:
            await process_reconcile_intents(store, datetime.now(UTC))
        except Exception:
            await db.rollback()
            if store.claimed is not None:
                try:
                    await backoff_failed_page(db, store.claimed, datetime.now(UTC))
                except Exception as exc:
                    logger.warning("Subscription reconcile backoff persistence failed: %s", type(exc).__name__)
            raise


async def nudge_subscription_reconcile() -> None:
    # A bounded, awaited attempt owns its SQL transaction through cleanup. A request
    # loop may end immediately after the response; do not detach a SQLite writer.
    try:
        await sync_subscription_access(None)
    except Exception as exc:
        # The durable intent remains pending. Never emit target payloads or credentials here.
        logger.warning("Subscription reconcile retry failed: %s", type(exc).__name__)


async def retry_subscription_reconcile() -> None:
    await nudge_subscription_reconcile()
    await retry_deferred_subscription_reconcile()


async def retry_deferred_subscription_reconcile() -> None:
    try:
        async with GetDB() as db:
            await process_deferred_intents(SqlReconcileIntents(db), datetime.now(UTC))
    except Exception as exc:
        logger.warning("Deferred subscription reconcile failed: %s", type(exc).__name__)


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
