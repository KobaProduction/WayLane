"""Revision rules for a verified Core entitlement change."""

from collections.abc import Callable
from dataclasses import dataclass
from enum import StrEnum


@dataclass(frozen=True)
class EntitlementRevision:
    revision: int
    state: str


class EntitlementConflict(Exception):
    pass


def should_commit(current: EntitlementRevision, requested: EntitlementRevision) -> bool:
    if requested.revision < current.revision or (
        requested.revision == current.revision and requested.state != current.state
    ):
        raise EntitlementConflict
    return requested.revision > current.revision


class SubscriptionEntitlement(StrEnum):
    ACTIVE = "active"
    PAYMENT_REQUIRED = "payment_required"
    SUSPENDED = "suspended"
    EXPIRED = "expired"
    CANCELLED = "cancelled"


def is_core_managed(subscription) -> bool:
    """Ownership is established by a committed Core revision, not by UUID presence."""
    return getattr(subscription, "entitlement_revision", 0) > 0 or getattr(subscription, "policy_revision", 0) > 0

def entitlement_allows_access(
    entitlement: str, *, entitlement_revision: int = 0, policy_revision: int = 0,
    allow_development_unpaid: Callable[[], bool],
) -> bool:
    """Standalone DEV may bypass payment only before Core owns commercial state."""
    return entitlement == SubscriptionEntitlement.ACTIVE or (
        entitlement == SubscriptionEntitlement.PAYMENT_REQUIRED
        and entitlement_revision == 0
        and policy_revision == 0
        and allow_development_unpaid()
    )
