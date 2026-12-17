from ipaddress import ip_network

import pytest

from app.core_wireguard_deployment.application import WireGuardDeployment
from app.core_wireguard_deployment.domain import DeployedSubnets, WireGuardSubnetRejected


class Inventory:
    def __init__(self, *deployed):
        self.items = deployed
        self.exclusions = []

    async def deployed(self, *, exclude_core_id: int | None):
        self.exclusions.append(exclude_core_id)
        for deployment in self.items:
            yield deployment


@pytest.mark.asyncio
async def test_non_wireguard_and_invalid_local_layout_do_not_read_inventory():
    inventory = Inventory()
    deployment = WireGuardDeployment(inventory)

    await deployment.validate((), exclude_core_id=None)
    with pytest.raises(WireGuardSubnetRejected, match="needs an IPv4 or IPv6 interface address"):
        await deployment.validate(((),), exclude_core_id=None)
    with pytest.raises(WireGuardSubnetRejected, match="10.0.0.0/25 overlaps 10.0.0.0/24 in the same core"):
        await deployment.validate(
            ((ip_network("10.0.0.0/24"),), (ip_network("10.0.0.0/25"),)),
            exclude_core_id=None,
        )

    assert inventory.exclusions == []


@pytest.mark.asyncio
async def test_layout_preserves_same_interface_compatibility_and_identical_namespaces():
    shared = ip_network("10.0.0.0/24")
    partial = ip_network("10.0.0.0/25")
    separate = ip_network("10.0.1.0/24")
    v6 = ip_network("fd00::/64")
    inventory = Inventory(DeployedSubnets("deployed IPv6", (v6,)))
    await WireGuardDeployment(inventory).validate(
        ((shared, partial), (separate,), (v6,)), exclude_core_id=89
    )

    inventory = Inventory(DeployedSubnets("shared core", (shared, v6)))
    await WireGuardDeployment(inventory).validate(((shared,), (shared, v6)), exclude_core_id=90)

    assert inventory.exclusions == [90]


@pytest.mark.asyncio
async def test_deployment_reports_first_canonical_overlap():
    inventory = Inventory(
        DeployedSubnets("same", (ip_network("10.0.0.0/24"),)),
        DeployedSubnets("first overlap", (ip_network("fd00::/48"),)),
        DeployedSubnets("other overlap", (ip_network("fd00::/56"),)),
    )
    with pytest.raises(
        WireGuardSubnetRejected, match="fd00::/64 overlaps fd00::/48 of core 'first overlap'"
    ):
        await WireGuardDeployment(inventory).validate(
            ((ip_network("10.0.0.0/24"), ip_network("fd00::/64")),), exclude_core_id=19
        )
    assert inventory.exclusions == [19]
