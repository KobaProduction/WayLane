from collections.abc import AsyncIterator
from typing import Protocol
from uuid import UUID

from app.core_wireguard_deployment.domain import DeployedSubnets


class WireGuardSubnetInventory(Protocol):
    def deployed(self, *, exclude_core_id: int | None) -> AsyncIterator[DeployedSubnets]: ...


class WireGuardPeerChanges(Protocol):
    async def reconcile_changed_ids(self) -> list[UUID]: ...

    async def commit(self) -> None: ...


class ChangedWireGuardSubscriptions(Protocol):
    async def refresh(self, changed_ids: list[UUID]) -> None: ...
