"""Reusable SQL predicates for committed subscription admission.

The environment adapter supplies the explicit DEV entitlement exception.
HTTP formatting and Node-specific Group/inbound scope belong to callers.
"""

from datetime import datetime

from sqlalchemy import and_, or_

from app.db.models import Admin, AdminRole, AdminStatus, Subscription, SubscriptionStatus
from app.subscription.adapters.entitlement_config import dev_unpaid_access_enabled


def subscription_admission_predicates(now: datetime):
    """Shared committed entitlement/status/quota policy; callers own group scope."""
    entitlement = Subscription.entitlement == "active"
    if dev_unpaid_access_enabled():
        entitlement = or_(entitlement, and_(
            Subscription.entitlement == "payment_required",
            Subscription.entitlement_revision == 0,
            Subscription.policy_revision == 0,
        ))
    return (
        entitlement,
        Subscription.status.in_([SubscriptionStatus.active, SubscriptionStatus.on_hold]),
        or_(Subscription._expire.is_(None), Subscription._expire > now),
        or_(Subscription.data_limit.is_(None), Subscription.data_limit <= 0,
            Subscription.used_traffic < Subscription.data_limit),
        or_(Admin.id.is_(None), Admin.status == AdminStatus.active,
            and_(Admin.status == AdminStatus.limited,
                 AdminRole.disconnect_users_when_limited.is_(False)),
            and_(Admin.status == AdminStatus.disabled,
                 AdminRole.disconnect_users_when_disabled.is_(False))),
    )
