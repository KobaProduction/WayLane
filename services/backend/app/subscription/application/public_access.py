"""Resolve one already-verified public identity and enforce provider-first access."""

from typing import Protocol
from uuid import UUID

from app.subscription.domain.entitlement import CommercialDecision, commercial_decision
from app.subscription.domain.public_access import (
    PublicAccessDenied,
    TechnicalState,
    commercial_denial,
    technical_denial,
)


class VerifiedAccount(Protocol):
    @property
    def uuid(self) -> UUID: ...
    @property
    def entitlement(self) -> str: ...
    @property
    def entitlement_revision(self) -> int: ...
    @property
    def policy_revision(self) -> int: ...


class PublicAccountMissing(Exception):
    def __init__(self, *, unresolved: bool):
        self.unresolved = unresolved
        super().__init__("Subscription not found" if unresolved else "Not Found")


class PublicAccessPort[Account](Protocol):
    async def resolve(self) -> VerifiedAccount | None: ...
    async def load(self, uuid: UUID) -> Account | None: ...
    def technical(self, account: Account) -> TechnicalState: ...
    def payment_required(self, account: Account) -> bool: ...
    async def externally_allows(self, uuid: UUID) -> bool: ...


async def require_public_access[Account](port: PublicAccessPort[Account]) -> Account:
    identity = await port.resolve()
    if identity is None:
        raise PublicAccountMissing(unresolved=True)
    account = await port.load(identity.uuid)
    if not account:
        raise PublicAccountMissing(unresolved=False)

    if reason := technical_denial(port.technical(account)):
        raise PublicAccessDenied(reason)
    decision = commercial_decision(
        identity.entitlement, entitlement_revision=identity.entitlement_revision,
        policy_revision=identity.policy_revision, payment_required=port.payment_required(account),
    )
    if decision == CommercialDecision.DENY or (
        decision == CommercialDecision.CHECK_PAYMENT and not await port.externally_allows(identity.uuid)
    ):
        raise PublicAccessDenied(commercial_denial(identity.entitlement))
    return account
