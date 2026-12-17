from app.core_wireguard_deployment.domain import InterfaceLayout, validate_against_deployed, validate_local_layout
from app.core_wireguard_deployment.ports import (
    ChangedWireGuardSubscriptions,
    WireGuardPeerChanges,
    WireGuardSubnetInventory,
)


class WireGuardDeployment:
    def __init__(self, inventory: WireGuardSubnetInventory) -> None:
        self.inventory = inventory

    async def validate(self, interfaces: InterfaceLayout, *, exclude_core_id: int | None) -> None:
        networks = validate_local_layout(interfaces)
        if not networks:
            return
        async for deployed in self.inventory.deployed(exclude_core_id=exclude_core_id):
            validate_against_deployed(networks, deployed)


class WireGuardPeerReconciliation:
    def __init__(self, peers: WireGuardPeerChanges, subscriptions: ChangedWireGuardSubscriptions) -> None:
        self.peers = peers
        self.subscriptions = subscriptions

    async def execute(self) -> None:
        changed_ids = await self.peers.reconcile_changed_ids()
        await self.peers.commit()
        if changed_ids:
            await self.subscriptions.refresh(changed_ids)
