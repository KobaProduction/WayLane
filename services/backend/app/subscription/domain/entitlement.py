"""Revision rules for a verified Core entitlement change."""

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


class CommercialDecision(StrEnum):
    ALLOW = "allow"
    DENY = "deny"
    CHECK_PAYMENT = "check_payment"


def commercial_decision(
    entitlement: str, *, entitlement_revision: int = 0, policy_revision: int = 0, payment_required: bool = False,
) -> CommercialDecision:
    if entitlement == SubscriptionEntitlement.ACTIVE:
        return CommercialDecision.ALLOW
    if entitlement != SubscriptionEntitlement.PAYMENT_REQUIRED or entitlement_revision != 0 or policy_revision != 0:
        return CommercialDecision.DENY
    return CommercialDecision.CHECK_PAYMENT if payment_required else CommercialDecision.ALLOW


def entitlement_allows_access(
    entitlement: str, *, entitlement_revision: int = 0, policy_revision: int = 0, payment_required: bool = False,
) -> bool:
    """Only committed admission can be exported to nodes."""
    return commercial_decision(
        entitlement, entitlement_revision=entitlement_revision, policy_revision=policy_revision,
        payment_required=payment_required,
    ) == CommercialDecision.ALLOW
