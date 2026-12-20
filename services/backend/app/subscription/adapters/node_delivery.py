from collections.abc import Callable
from contextlib import AbstractAsyncContextManager
from time import monotonic

from sqlalchemy.ext.asyncio import AsyncSession

from app.db import GetDB
from app.db.models import Subscription, SubscriptionStatus
from app.node_subscription_sync.adapters import enqueue_managed_subscription_changes
from app.observability.operations import emit
from app.subscription.domain.entitlement import entitlement_allows_access
from app.subscription.domain.node_delivery import admission_signature


def default_session() -> AbstractAsyncContextManager[AsyncSession]:
    return GetDB()


class SqlNodeSubscriptionReconcile:
    def __init__(self, sessions: Callable[[], AbstractAsyncContextManager[AsyncSession]]) -> None:
        self.sessions = sessions

    async def enqueue_current(self) -> int:
        async with self.sessions() as db:
            return await enqueue_managed_subscription_changes(db)


class DeliveryMetrics:
    def elapsed_clock(self) -> float:
        return monotonic()

    def failed(self, duration_ms: int) -> None:
        emit("subscription.reconcile", outcome="failed", duration_ms=duration_ms)

    def completed(self, targets: int, duration_ms: int) -> None:
        emit("subscription.reconcile", outcome="queued" if targets else "no_target",
             target_nodes=targets, duration_ms=duration_ms)


async def node_payload_signature(subscription: Subscription) -> tuple[str, bytes, tuple[str, ...]]:
    """Compare immutable delivery inputs without treating unrelated metadata as runtime admission."""
    tags = await _loaded_delivery_tags(subscription)
    eligible = _node_delivery_eligible(subscription, tags, await subscription.awaitable_attrs.payment_required)
    settings = subscription.proxy_settings if eligible else None
    return admission_signature(str(subscription.uuid), settings, tags if eligible else ())


async def _loaded_delivery_tags(subscription: Subscription) -> set[str]:
    groups = subscription.__dict__.get("groups")
    if groups is None:
        return set(await subscription.inbounds())
    tags = set()
    for group in groups:
        if group.is_disabled:
            continue
        inbounds = group.__dict__.get("inbounds")
        if inbounds is None:
            return set(await subscription.inbounds())
        tags.update(inbound.tag for inbound in inbounds)
    return tags


def _node_delivery_eligible(subscription: Subscription, tags: set[str], payment_required: bool) -> bool:
    return (
        entitlement_allows_access(
            subscription.entitlement, payment_required=payment_required,
            entitlement_revision=subscription.entitlement_revision,
            policy_revision=subscription.policy_revision,
        )
        and subscription.status in (SubscriptionStatus.active, SubscriptionStatus.on_hold)
        and not subscription.is_expired
        and not subscription.is_limited
        and bool(tags)
    )
