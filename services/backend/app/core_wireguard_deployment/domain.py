from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from ipaddress import IPv4Network, IPv6Network, ip_address, ip_interface, ip_network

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


MAX_PEERS = 4096
PEER_REPORT_TTL = 35
PEER_CAPABILITY = "blazecore.wireguard-peers.v2"
PEER_USAGE = "blazecore.peer-usage.v1"


def static_peer_routes(peers, field: str) -> list[str]:
    if not isinstance(peers, list):
        raise TypeError("Invalid WireGuard peer list")
    routes = []
    for peer in peers:
        values = peer.get(field, []) if isinstance(peer, dict) else None
        if not isinstance(values, list) or not all(isinstance(address, str) for address in values):
            raise ValueError("Invalid WireGuard peer routes")
        routes.extend(values)
    return routes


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


def overlapping_pools(networks: Iterable[WireGuardNetwork]) -> set[str]:
    return conflicting_route_owners((str(network), network) for network in set(networks))


def conflicting_route_owners(routes: Iterable[tuple[str, WireGuardNetwork]]) -> set[str]:
    """Mark both owners of equal or nested CIDRs, independently of dispatch order."""
    invalid = set()
    outer = None
    previous = None
    for owner, network in sorted(routes, key=lambda pair: (pair[1].version, pair[1])):
        if outer is None or outer.version != network.version or not network.overlaps(outer):
            outer, previous = network, owner
        elif previous != owner:
            invalid.update((previous, owner))
    return invalid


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

def interface_networks(addresses: Iterable[str] | None) -> list[WireGuardNetwork]:
    """Unique interface networks in supplied order; ignore invalid address records."""
    unique: dict[str, WireGuardNetwork] = {}
    for entry in addresses or ():
        try:
            network = ip_interface(str(entry).strip()).network
        except ValueError:
            continue
        unique.setdefault(str(network), network)
    return list(unique.values())


def parse_peer_network(entry: str) -> WireGuardNetwork | None:
    try:
        return ip_network(str(entry).strip(), strict=False)
    except ValueError:
        return None


def reserved_offsets(addresses: Iterable[str], subnet: WireGuardNetwork) -> set[int]:
    offsets: set[int] = set()
    base = int(subnet.network_address)
    for cidr in addresses:
        try:
            iface = ip_interface(str(cidr).strip())
        except ValueError:
            continue
        if iface.version == subnet.version and iface.ip in subnet:
            offsets.add(int(iface.ip) - base)
    return offsets


def peer_host_offset(network: WireGuardNetwork, reserved: frozenset[int], address: str,
                     routes: tuple[WireGuardNetwork, ...] = ()) -> int | None:
    peer = parse_peer_network(address)
    if peer is None or peer.num_addresses != 1 or peer.network_address not in network:
        return None
    host = peer.network_address
    offset = int(host) - int(network.network_address)
    if not usable_pool_offset(network, reserved, offset) or any(host in route for route in routes):
        return None
    return offset


def pick_peer_ip_for_inbound(inbound_addresses: Iterable[str], peer_ips: Iterable[str]) -> list[str]:
    """Select the stored peer entries belonging to this specific interface."""
    networks = interface_networks(inbound_addresses)
    if not networks:
        return []
    selected = []
    for entry in peer_ips or ():
        peer = parse_peer_network(entry)
        if peer is not None and any(peer.network_address in network for network in networks):
            selected.append(str(entry))
    return selected


class SiteConflict(ValueError):
    """The device settings conflict with the applied WireGuard server."""


def site_network(value: str) -> WireGuardNetwork:
    if "%" in value:
        raise SiteConflict("WireGuard routes cannot contain an IPv6 zone")
    return ip_network(value)


@dataclass(frozen=True, slots=True)
class SitePolicy:
    pools: tuple[WireGuardNetwork, ...]
    static: tuple[WireGuardNetwork, ...]
    max_routes: int

    def validate(self, routes: Sequence[str], *, raw_ip: bool, busy: Iterable[WireGuardNetwork] = ()) -> None:
        if not 1 <= len(routes) <= self.max_routes or site_network(routes[0]).num_addresses != 1:
            raise SiteConflict("Expected a device address followed by optional site routes")
        if len(routes) > 1 and not raw_ip:
            raise SiteConflict("Delegated routes require raw_ip")
        occupied = [*self.static, *busy]
        for index, value in enumerate(routes):
            network = site_network(value)
            if index:
                _site_network(network, self.pools)
            if any(n.overlaps(network) for n in occupied):
                raise SiteConflict("WireGuard routes overlap")
            occupied.append(network)


_PRIVATE = tuple(ip_network(value) for value in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "fc00::/7"))


def site_endpoint(value: str) -> str:
    if not value:
        return ""
    host, _, port = value.rpartition(":")
    if not port.isascii() or not port.isdecimal() or not 1 <= int(port) <= 65535 or "%" in host:
        raise SiteConflict("Invalid WireGuard endpoint")
    address = ip_address(host[1:-1] if host.startswith("[") and host.endswith("]") else host)
    if (address.is_multicast or address.is_unspecified or address.is_loopback or address.is_link_local
            or str(address) == "255.255.255.255" or (address.version == 6 and address.ipv4_mapped)):
        raise SiteConflict("Invalid WireGuard endpoint")
    if address.version == 6:
        if not host.startswith("["):
            raise SiteConflict("Expected a bracketed IPv6 endpoint")
        return f"[{address}]:{int(port)}"
    if host.startswith("["):
        raise SiteConflict("Expected a literal IPv4 endpoint")
    return f"{address}:{int(port)}"


def _site_network(network: WireGuardNetwork, pools: Sequence[WireGuardNetwork]) -> None:
    if not any(network.version == n.version and network.subnet_of(n) for n in _PRIVATE):
        raise SiteConflict("Expected a private site network")
    if any(n.overlaps(network) for n in pools):
        raise SiteConflict("A site route overlaps a client pool")
