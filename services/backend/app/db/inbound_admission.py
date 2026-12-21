"""Shared UUID membership query for explicitly managed inbound tags."""

from collections.abc import Iterable
from datetime import datetime
from uuid import UUID

from sqlalchemy import and_, select

from app.db.models import (
    Admin,
    AdminRole,
    Group,
    ProxyInbound,
    Subscription,
    inbounds_groups_association,
    subscriptions_groups_association,
)
from app.db.subscription_admission import subscription_admission_predicates


def accessible_tags_stmt(*, tags: Iterable[str] | None = None, subscription_uuids: Iterable[UUID] | None = None):
    """Join subscription UUIDs to enabled groups and inbound tags."""
    stmt = (
        select(subscriptions_groups_association.c.subscription_uuid, ProxyInbound.tag)
        .join(
            Group,
            and_(Group.id == subscriptions_groups_association.c.groups_id, Group.is_disabled.is_(False)),
        )
        .join(inbounds_groups_association, inbounds_groups_association.c.group_id == Group.id)
        .join(ProxyInbound, ProxyInbound.id == inbounds_groups_association.c.inbound_id)
    )
    if tags is not None:
        stmt = stmt.where(ProxyInbound.tag.in_(list(tags)))
    if subscription_uuids is not None:
        stmt = stmt.where(subscriptions_groups_association.c.subscription_uuid.in_(list(subscription_uuids)))
    return stmt


def admitted_subscription_pairs(now: datetime):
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
