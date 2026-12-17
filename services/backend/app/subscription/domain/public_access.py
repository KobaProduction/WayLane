"""Provider-state denial and stable public reason categories."""

from enum import StrEnum
from typing import Protocol


class DenialReason(StrEnum):
    technical = "access_denied"
    expiry = "subscription_expired"
    quota = "traffic_limit"
    payment = "payment_required"
    commercial = "commercial_denied"


class TechnicalState(Protocol):
    @property
    def status(self) -> str: ...
    @property
    def is_expired(self) -> bool: ...
    @property
    def is_limited(self) -> bool: ...


def technical_denial(state: TechnicalState) -> DenialReason | None:
    if state.status not in {"active", "on_hold"} or state.is_expired or state.is_limited:
        if state.is_expired or state.status == "expired":
            return DenialReason.expiry
        if state.is_limited or state.status == "limited":
            return DenialReason.quota
        return DenialReason.technical
    return None


def commercial_denial(entitlement: str) -> DenialReason:
    if entitlement == "payment_required":
        return DenialReason.payment
    if entitlement == "expired":
        return DenialReason.expiry
    return DenialReason.commercial


class PublicAccessDenied(Exception):
    def __init__(self, reason: DenialReason):
        self.reason = reason
        super().__init__(reason.value)
