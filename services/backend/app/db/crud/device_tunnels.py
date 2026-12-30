"""WireGuard is allocated in the HWID registration transaction, before outbox delivery."""

from dataclasses import dataclass, field
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core_configs_catalog.adapters.wireguard_inventory import deployed_interfaces, peer_scopes
from app.core_wireguard_deployment.domain import MAX_PEERS
from app.db.crud.wireguard import DevicePoolExhausted, DevicePools, get_subscriptions_accessible_tags
from app.db.crud.wireguard_leases import claim, owned_leases, peer_count
from app.db.models import Subscription, SubscriptionHWID, wireguard_peer_imports
from app.subscription.domain.device_admission import DeviceAdmissionDenied, DeviceRejection


@dataclass
class TunnelRequest:
    tags: set[str]
    nonce: bytes = field(repr=False)
    optional: bool
    limit: int = field(init=False)
    pools: DevicePools = field(init=False, repr=False)
    inventory: list[dict] = field(init=False, repr=False)
    scopes: dict[str, dict[str, str]] = field(init=False, repr=False)
    allowed_tags: set[str] = field(default_factory=set, init=False)
    result: tuple[bytes, list[str]] | None = field(default=None, init=False, repr=False)

    async def lock(self, db: AsyncSession) -> None:
        inventory = await deployed_interfaces(db)
        self.scopes = peer_scopes(inventory, self.tags)
        tags = {tag for scope in self.scopes.values() for tag in scope.values()}
        self.pools = await DevicePools.lock(db, tags, inventory)
        self.allowed_tags = self.tags & tags
        self.allowed_tags.difference_update(item["interface_name"] for item in inventory if not item["ready"])
        self.inventory = inventory

    async def _current_targets(self, db: AsyncSession, uuid: UUID) -> dict[str, str | None]:
        tags = (await get_subscriptions_accessible_tags(db, [uuid])).get(uuid, set()) & self.tags
        query = select(Subscription.proxy_settings).where(Subscription.uuid == uuid, Subscription.access_nonce == self.nonce)
        settings = await db.scalar(query)
        if settings is None:
            raise DeviceAdmissionDenied(DeviceRejection.identity_required)
        if not self.scopes:
            return {}
        # Acquiring the subscription and device locks may outlast the report.
        if self.inventory != await deployed_interfaces(db):
            return {}
        tags &= self.allowed_tags
        targets = self.pools.targets(settings, tags)
        self.allowed_tags = {tag for scope in self.scopes.values() for key, tag in scope.items()
                             if key in targets and tag in tags}
        return targets

    async def allocate(self, db: AsyncSession, uuid: UUID, hwid: str) -> None:
        targets = await self._current_targets(db, uuid)
        if not targets:
            if self.optional:
                return
            raise DevicePoolExhausted
        device = await db.scalar(select(SubscriptionHWID.id).where(
            SubscriptionHWID.subscription_uuid == uuid, SubscriptionHWID.hwid == hwid,
        ))
        rows = await owned_leases(db, [uuid])
        owners = set(await db.scalars(select(wireguard_peer_imports.c.device_id).join(
            SubscriptionHWID, SubscriptionHWID.id == wireguard_peer_imports.c.device_id,
        ).where(SubscriptionHWID.subscription_uuid == uuid)))
        if device is None or device in owners:
            raise DeviceAdmissionDenied(DeviceRejection.identity_required)
        owners.update(row.device_id for row in rows)
        if len(owners) >= self.limit and device not in sorted(owners)[:self.limit]:
            if self.optional:
                return
            raise DeviceAdmissionDenied(DeviceRejection.cap_reached)
        await self._claim(db, device, rows, targets)

    async def _claim(self, db, device, rows, targets) -> None:
        try:
            async with db.begin_nested():
                result = await claim(db, device, rows, targets, self.pools)
                for scope in self.scopes.values():
                    if scope and await peer_count(db, scope) > MAX_PEERS:
                        raise DevicePoolExhausted
                self.result = result
        except DevicePoolExhausted:
            if not self.optional:
                raise
