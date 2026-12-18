"""UUID-first Xray subscription admission over the existing binary WSS Core desired state.

A Node's inbound must be explicitly opted in. No accounts or raw credentials
are persisted in Node desired JSON. The latest committed commercial admission,
Group membership and protocol credentials are read for each authenticated WSS
frame, so an obsolete queued update cannot re-enable a revoked subscription.
"""

from __future__ import annotations

from collections.abc import Sequence
from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import and_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import (
    Admin,
    AdminRole,
    Group,
    ProxyInbound,
    Subscription,
    inbounds_groups_association,
    node_agent_registrations,
    node_agent_xray_desired,
    node_agent_xray_managed_inbounds,
    subscriptions_groups_association,
)
from app.db.subscription_admission import subscription_admission_predicates
from app.observability.operations import emit
from app.xray_admission_projection import domain as projection
from app.xray_admission_projection.application import materialize

SUPPORTED_PROTOCOLS = projection.SUPPORTED_PROTOCOLS
MAX_MANAGED_INBOUNDS = projection.MAX_MANAGED_INBOUNDS
MAX_USERS_PER_INBOUND = projection.MAX_USERS_PER_INBOUND
MAX_TARGET_NODES = 256
MAX_XRAY_PAYLOAD_BYTES = projection.MAX_XRAY_PAYLOAD_BYTES

ManagedSubscriptionError = projection.ManagedSubscriptionError
_inbound_map = projection._inbound_map
_subscription_client = projection._subscription_client
validate_managed_inbound_baseline = projection.validate_managed_inbound_baseline


async def ensure_assigned_editor_core_compatible(
    db: AsyncSession, core_id: int, config: dict, *, requires_xray_shape: bool = True,
) -> None:
    """Reject editor changes that would corrupt existing managed admission."""
    rows = (await db.execute(
        select(node_agent_xray_managed_inbounds.c.inbound_tag)
        .join(node_agent_xray_desired,
              node_agent_xray_managed_inbounds.c.node_uuid == node_agent_xray_desired.c.node_uuid)
        .where(node_agent_xray_desired.c.source_core_id == core_id)
        .distinct().limit(MAX_MANAGED_INBOUNDS * MAX_TARGET_NODES + 1)
    )).scalars().all()
    if len(rows) > MAX_MANAGED_INBOUNDS * MAX_TARGET_NODES:
        raise ManagedSubscriptionError("Too many managed inbound bindings for this Core")
    if requires_xray_shape:
        validate_managed_inbound_baseline(config, list(rows))
    elif rows:
        raise ManagedSubscriptionError("A native document cannot serve assigned Xray managed inbounds")


async def managed_inbound_tags(db: AsyncSession, node_uuid: str) -> list[str]:
    return list((await db.execute(
        select(node_agent_xray_managed_inbounds.c.inbound_tag)
        .where(node_agent_xray_managed_inbounds.c.node_uuid == node_uuid)
        .order_by(node_agent_xray_managed_inbounds.c.inbound_tag)
        .limit(MAX_MANAGED_INBOUNDS + 1)
    )).scalars())


def _admitted_subscription_pairs(now: datetime):
    # The same current admission criteria serve WSS materialization and mutation review.
    return (
        select(ProxyInbound.tag.label("inbound_tag"), Subscription.uuid.label("subscription_uuid"))
        .select_from(Subscription)
        .join(subscriptions_groups_association,
              subscriptions_groups_association.c.subscription_uuid == Subscription.uuid)
        .join(Group, and_(Group.id == subscriptions_groups_association.c.groups_id,
                          Group.is_disabled.is_(False)))
        .join(inbounds_groups_association,
              inbounds_groups_association.c.group_id == Group.id)
        .join(ProxyInbound, ProxyInbound.id == inbounds_groups_association.c.inbound_id)
        .outerjoin(Admin, Admin.id == Subscription.admin_id)
        .outerjoin(AdminRole, AdminRole.id == Admin.role_id)
        .where(*subscription_admission_predicates(now))
    )


async def managed_xray_admission(db: AsyncSession, subjects: Sequence[UUID], now: datetime) -> set[UUID]:
    """Project a bounded selection's membership in approved, refreshable managed inbounds."""
    if not subjects:
        return set()
    tags = (
        select(node_agent_xray_managed_inbounds.c.inbound_tag)
        .join(node_agent_xray_desired, node_agent_xray_desired.c.node_uuid == node_agent_xray_managed_inbounds.c.node_uuid)
        .join(node_agent_registrations, node_agent_registrations.c.node_uuid == node_agent_xray_desired.c.node_uuid)
        .where(node_agent_registrations.c.status == "approved")
        .where(node_agent_xray_desired.c.runtime_status.not_in(["stopped", "error"]))
        .where(node_agent_xray_desired.c.action != "stop")
    )
    visible = (
        _admitted_subscription_pairs(now)
        .with_only_columns(Subscription.uuid)
        .where(Subscription.uuid.in_(subjects), ProxyInbound.tag.in_(tags))
        .distinct()
    )
    return set((await db.scalars(visible)).all())


def _managed_subscription_candidates_stmt(tags: list[str], now: datetime):
    """Deduplicate scalar entitlement identities before loading JSON credentials."""
    # PostgreSQL JSON has no equality operator; DISTINCT only the scalar pair.
    pairs = _admitted_subscription_pairs(now).where(ProxyInbound.tag.in_(tags)).distinct().subquery()
    stmt = (
        select(pairs.c.inbound_tag, pairs.c.subscription_uuid, Subscription.proxy_settings)
        .join(Subscription, Subscription.uuid == pairs.c.subscription_uuid)
        .order_by(pairs.c.inbound_tag, pairs.c.subscription_uuid)
        .limit(MAX_MANAGED_INBOUNDS * MAX_USERS_PER_INBOUND + 1)
    )
    return stmt


class _SQLAdmissionProjection:
    def __init__(self, db: AsyncSession):
        self.db = db

    async def tags(self, node: str):
        return await managed_inbound_tags(self.db, node)

    async def eligible(self, tags: list[str]):
        stmt = _managed_subscription_candidates_stmt(tags, datetime.now(UTC))
        return [projection.Candidate(*row) for row in (await self.db.execute(stmt)).all()]

    def observe(self, node: str, managed_inbounds: int, client_bindings: int, candidate_bindings: int) -> None:
        # Projected bindings, not a claim that the Node has applied this state.
        emit("node.xray.admission", node_uuid=node, managed_inbounds=managed_inbounds,
             client_bindings=client_bindings, candidate_bindings=candidate_bindings)


async def inject_managed_subscriptions(
    db: AsyncSession, node_uuid: str, config: dict, *, managed_tags: list[str] | None = None,
) -> dict:
    """Build an in-memory WSS payload. Never write the result into desired state."""
    return await materialize(_SQLAdmissionProjection(db), node_uuid, config, managed_tags=managed_tags)
