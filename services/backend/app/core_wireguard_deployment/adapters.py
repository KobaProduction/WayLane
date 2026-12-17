from collections.abc import AsyncIterator
from uuid import UUID

from app.core_wireguard_deployment.application import WireGuardPeerReconciliation
from app.core_wireguard_deployment.domain import DeployedSubnets, InterfaceLayout
from app.db import AsyncSession
from app.db.crud.subscription import get_subscriptions_by_uuid_batch
from app.db.crud.wireguard import get_wg_cores, reconcile_wireguard_subnets, wg_core_interfaces, wg_core_subnets
from app.db.models import CoreConfig
from app.models.core import CoreCreate
from app.subscription_delivery import sync_subscriptions


def wireguard_layout(core: CoreConfig | CoreCreate) -> InterfaceLayout:
    return tuple(tuple(wg_core_subnets(interface)) for interface in wg_core_interfaces(core))


class SqlWireGuardSubnetInventory:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def deployed(self, *, exclude_core_id: int | None) -> AsyncIterator[DeployedSubnets]:
        for core in await get_wg_cores(self.db):
            if core.id == exclude_core_id:
                continue
            networks = tuple(network for interface in wireguard_layout(core) for network in interface)
            yield DeployedSubnets(core.name, networks)


class _SqlWireGuardPeerChanges:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def reconcile_changed_ids(self) -> list[UUID]:
        return await reconcile_wireguard_subnets(self.db)

    async def commit(self) -> None:
        await self.db.commit()


class _RuntimeWireGuardSubscriptions:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def refresh(self, changed_ids: list[UUID]) -> None:
        users = await get_subscriptions_by_uuid_batch(self.db, changed_ids, load_admin_role=True)
        await sync_subscriptions(users)


async def reconcile_wireguard_core_change(db: AsyncSession) -> None:
    await WireGuardPeerReconciliation(_SqlWireGuardPeerChanges(db), _RuntimeWireGuardSubscriptions(db)).execute()
