"""Resolve a committed role transition to opted-in Node IDs, without materializing subscriptions."""

from datetime import UTC, datetime

from sqlalchemy import Select, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.admin_access.domain.roles import RoleRefreshImpact
from app.db.models import (
    Admin,
    AdminStatus,
    ProxyInbound,
    Subscription,
    SubscriptionStatus,
    inbounds_groups_association,
    node_agent_registrations,
    node_agent_xray_desired,
    node_agent_xray_managed_inbounds,
    subscriptions_groups_association,
)
from app.db.subscription_reconcile import stage_scoped_retries
from app.node_subscription_sync.domain import MANUAL_SYNC_ACTION


def _affected_tags(impact: RoleRefreshImpact) -> Select[tuple[str]]:
    # Keep disabled Group mappings for stale revocations; the Node recomputes
    # actual eligibility after loading the latest committed role and group state.
    return (
        select(ProxyInbound.tag)
        .select_from(Subscription)
        .join(Admin, Admin.id == Subscription.admin_id)
        .join(subscriptions_groups_association, subscriptions_groups_association.c.subscription_uuid == Subscription.uuid)
        .join(inbounds_groups_association,
              inbounds_groups_association.c.group_id == subscriptions_groups_association.c.groups_id)
        .join(ProxyInbound, ProxyInbound.id == inbounds_groups_association.c.inbound_id)
        .where(Admin.role_id == impact.role_id, Admin.status.in_([AdminStatus(status) for status in impact.statuses]))
        .where(Subscription.status.in_([SubscriptionStatus.active, SubscriptionStatus.on_hold]))
    )


def _scoped_nodes(impact: RoleRefreshImpact) -> Select[tuple[str]]:
    bindings = node_agent_xray_managed_inbounds.c
    desired = node_agent_xray_desired.c
    registrations = node_agent_registrations.c
    return (
        select(bindings.node_uuid)
        .select_from(node_agent_xray_managed_inbounds)
        .join(node_agent_xray_desired, desired.node_uuid == bindings.node_uuid)
        .join(node_agent_registrations, registrations.node_uuid == bindings.node_uuid)
        .where(bindings.inbound_tag.in_(_affected_tags(impact)), registrations.status == "approved")
        .where(desired.runtime_status != "stopped", desired.action != "stop")
        # A failed strict sync does not cancel later policy changes on this approved, opted-in Node.
        .where(or_(desired.runtime_status != "error", desired.action == MANUAL_SYNC_ACTION))
        .distinct()
    )


async def stage_role_refresh(db: AsyncSession, impact: RoleRefreshImpact) -> None:
    await stage_scoped_retries(db, _scoped_nodes(impact), datetime.now(UTC))
