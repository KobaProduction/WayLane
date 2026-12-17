"""Bind public account lookup to existing verification, SQL shapes and entitlement."""

from collections.abc import Awaitable, Callable
from typing import TypedDict
from uuid import UUID

from app.db import AsyncSession
from app.db.models import Subscription
from app.subscription.adapters.entitlement_config import entitlement_allows_access
from app.subscription.adapters.external_access import external_commercial_access_granted
from app.subscription.application.public_access import VerifiedAccount
from app.subscription.domain.public_access import TechnicalState


class SubscriptionRead(TypedDict):
    load_admin: bool
    load_admin_role: bool
    load_next_plan: bool
    load_usage_logs: bool
    load_groups: bool
    load_lifetime_used_traffic: bool


class SqlPublicAccess:
    def __init__(
        self, db: AsyncSession, token: str,
        *, verify: Callable[[AsyncSession, str], Awaitable[VerifiedAccount | None]],
        read: Callable[..., Awaitable[Subscription | None]],
        read_wireguard: Callable[..., Awaitable[Subscription | None]],
        options: SubscriptionRead, wireguard_fast: bool,
    ):
        self.db, self.token, self.verify = db, token, verify
        self.read, self.read_wireguard = read, read_wireguard
        self.options, self.wireguard_fast = options, wireguard_fast

    async def resolve(self) -> VerifiedAccount | None:
        return await self.verify(self.db, self.token)

    async def load(self, uuid: UUID) -> Subscription | None:
        if self.wireguard_fast:
            return await self.read_wireguard(self.db, uuid, load_admin_role=self.options["load_admin_role"])
        return await self.read(self.db, uuid, **self.options)

    def technical(self, account: Subscription) -> TechnicalState:
        return account

    def locally_allows(self, identity: VerifiedAccount) -> bool:
        return entitlement_allows_access(
            identity.entitlement, entitlement_revision=getattr(identity, "entitlement_revision", 0),
            policy_revision=getattr(identity, "policy_revision", 0),
        )

    async def externally_allows(self, uuid: UUID) -> bool:
        return await external_commercial_access_granted(uuid)
