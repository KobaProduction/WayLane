from collections.abc import Callable
from contextlib import AbstractAsyncContextManager
from time import monotonic

from sqlalchemy.ext.asyncio import AsyncSession

from app.db import GetDB
from app.db.models import Subscription, SubscriptionStatus
from app.node_subscription_desired import enqueue_managed_subscription_changes
from app.observability.operations import emit
from app.subscription.domain.node_delivery import admission_signature
from app.subscription.entitlements import entitlement_allows_access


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
    """Compare product admission without depending on the removed RPC schema."""
    groups = subscription.__dict__.get("groups")
    tags: set[str] = set()
    if groups is None:
        tags = set(await subscription.inbounds())
    else:
        for group in groups:
            if group.is_disabled:
                continue
            inbounds = group.__dict__.get("inbounds")
            if inbounds is None:
                tags = set(await subscription.inbounds())
                break
            tags.update(inbound.tag for inbound in inbounds)
    # A client is present only if current admission permits it. Unrelated
    # metadata, an unchanged quota, or inactive-account status changes are
    # not a reason to reconfigure a running VPN Core.
    eligible = (
        entitlement_allows_access(
            subscription.entitlement,
            entitlement_revision=subscription.entitlement_revision,
            policy_revision=subscription.policy_revision,
        )
        and subscription.status in (SubscriptionStatus.active, SubscriptionStatus.on_hold)
        and not subscription.is_expired
        and not subscription.is_limited
        and bool(tags)
    )
    settings = subscription.proxy_settings if eligible else None
    return admission_signature(str(subscription.uuid), settings, tags if eligible else ())
