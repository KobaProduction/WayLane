from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from ipaddress import IPv4Network, IPv6Network

type WireGuardNetwork = IPv4Network | IPv6Network
type InterfaceLayout = tuple[tuple[WireGuardNetwork, ...], ...]


@dataclass(frozen=True, slots=True)
class DeployedSubnets:
    core_name: str
    networks: tuple[WireGuardNetwork, ...]


@dataclass(frozen=True, slots=True)
class WireGuardPoolUsage:
    capacity: int
    used: int
    free: int
    free_ips: list[str]


def usable_pool_offset(network: WireGuardNetwork, reserved: frozenset[int], offset: int) -> bool:
    return 0 < offset < network.num_addresses - 1 and offset not in reserved


def usable_pool_capacity(network: WireGuardNetwork, reserved: frozenset[int]) -> int:
    last_host = network.num_addresses - 1
    in_range_reserved = sum(1 for offset in reserved if 0 < offset < last_host)
    return max(0, last_host - 1 - in_range_reserved)


def project_pool_usage(
    network: WireGuardNetwork,
    reserved: frozenset[int],
    next_offset: int,
    recycled: Iterable[int],
    *,
    free_limit: int,
) -> WireGuardPoolUsage:
    recycled_offsets = sorted(offset for offset in recycled if usable_pool_offset(network, reserved, offset))
    reserved_below = sum(1 for offset in reserved if 0 < offset < next_offset)
    used = max(0, next_offset - 1 - reserved_below - len(recycled_offsets))
    capacity = usable_pool_capacity(network, reserved)

    address_type = type(network.network_address)
    base = int(network.network_address)
    free_ips = [str(address_type(base + offset)) for offset in recycled_offsets[:free_limit]]
    offset = next_offset
    last_host = network.num_addresses - 1
    # Visit only the space needed for the preview; an IPv6 pool may be enormous.
    while len(free_ips) < free_limit and offset < last_host:
        if offset not in reserved:
            free_ips.append(str(address_type(base + offset)))
        offset += 1

    return WireGuardPoolUsage(capacity, used, max(0, capacity - used), free_ips)


class WireGuardSubnetRejected(ValueError):
    """The proposed WireGuard subnets cannot be deployed together."""


def _overlap(network: WireGuardNetwork, others: Sequence[WireGuardNetwork]) -> WireGuardNetwork | None:
    return next((other for other in others if network != other and network.overlaps(other)), None)


def validate_local_layout(interfaces: InterfaceLayout) -> tuple[WireGuardNetwork, ...]:
    if interfaces and not any(interfaces):
        raise WireGuardSubnetRejected("WireGuard core needs an IPv4 or IPv6 interface address")
    previous: list[WireGuardNetwork] = []
    for interface in interfaces:
        for network in interface:
            if (other := _overlap(network, previous)) is not None:
                raise WireGuardSubnetRejected(f"WireGuard subnet {network} overlaps {other} in the same core")
        # Layout compatibility is checked between interfaces, not within the same interface.
        previous.extend(interface)
    return tuple(previous)


def validate_against_deployed(
    networks: Sequence[WireGuardNetwork], deployed: DeployedSubnets
) -> None:
    for network in networks:
        if (other := _overlap(network, deployed.networks)) is not None:
            raise WireGuardSubnetRejected(
                f"WireGuard subnet {network} overlaps {other} "
                f"of core '{deployed.core_name}' — use the identical CIDR or a disjoint subnet"
            )
