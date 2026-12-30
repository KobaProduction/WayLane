"""Match a WGDashboard snapshot to static peers without issuing any credentials."""

import base64
import math
from dataclasses import dataclass
from ipaddress import ip_network


class SnapshotMismatch(ValueError):
    """The snapshot cannot describe this listener unambiguously."""


@dataclass(frozen=True, slots=True)
class ImportedPeer:
    name: str
    public_key: str
    routes: tuple[str, ...]
    mtu: int
    keepalive: int
    dns: str
    client_routes: str
    remote_endpoint: str
    peer_endpoint: str
    peer_keepalive: int
    upload: int
    download: int


def _bytes(row: dict, direction: str) -> int:
    values = [row[f"{prefix}_{direction}"] for prefix in ("total", "cumu")]
    if not all(type(v) in (float, int) and math.isfinite(v) and 0 <= v < 2**33 for v in values):
        raise SnapshotMismatch("Invalid WGDashboard counter")
    return sum(round(v * 2**30) for v in values)


def _verified_routes(row: dict, peer: dict) -> tuple[str, ...]:
    routes = peer["allowed_ips"]
    if peer.get("pre_shared_key"):
        raise SnapshotMismatch("Unsupported pre-shared key")
    key = row["id"]
    raw = base64.b64decode(key, validate=True)
    if len(raw) != 32 or base64.b64encode(raw).decode() != key:
        raise SnapshotMismatch("Invalid peer identity")
    actual = tuple(str(ip_network(value)) for value in routes)
    saved = [str(ip_network(value.strip())) for value in row["allowed_ip"].split(",")]
    if not actual or sorted(actual) != sorted(saved) or len(set(actual)) != len(actual):
        raise SnapshotMismatch("AllowedIPs changed")
    validate_routes(actual, [], [])
    return actual


def _peer(row: dict, peer: dict) -> ImportedPeer:
    actual = _verified_routes(row, peer)
    key = row["id"]
    up, down = _bytes(row, "receive"), _bytes(row, "sent")
    if up + down >= 2**63 or abs(up + down - _bytes(row, "data")) > 2:
        raise SnapshotMismatch("Inconsistent WGDashboard totals")
    name = str(row["name"] or actual[0]).strip()
    if not name or len(name) > 256 or not name.isprintable():
        raise SnapshotMismatch("Invalid device name")
    mtu, keepalive = int(row["mtu"]), int(row["keepalive"])
    if not 0 < mtu <= 65535 or not 0 <= keepalive <= 65535:
        raise SnapshotMismatch("Invalid WireGuard settings")
    return ImportedPeer(name, key, actual, mtu, keepalive, row["DNS"] or "",
                        row["endpoint_allowed_ip"] or "", row["remote_endpoint"] or "",
                        peer.get("endpoint") or "", peer.get("persistent_keepalive", 0), up, down)



_PRIVATE = tuple(ip_network(value) for value in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "fc00::/7"))


def validate_routes(routes, busy, pools):
    occupied = [ip_network(value) for value in busy]
    for index, value in enumerate(routes):
        network = ip_network(value)
        if index == 0 and network.num_addresses != 1:
            raise SnapshotMismatch("A single device address is required")
        if index and not any(network.version == n.version and network.subnet_of(n) for n in _PRIVATE):
            raise SnapshotMismatch("Expected a private site network")
        if index and any(n.overlaps(network) for n in pools):
            raise SnapshotMismatch("A site route overlaps a client pool")
        if any(n.overlaps(network) for n in occupied):
            raise SnapshotMismatch("WireGuard routes overlap")
        occupied.append(network)


def match_snapshot(rows: list[dict], peers: list[dict]) -> list[ImportedPeer]:
    live = {p["public_key"]: p for p in peers}
    if not rows or len(live) != len(peers) or len(rows) != len(live) or {r["id"] for r in rows} != live.keys():
        raise SnapshotMismatch("Expected exactly the applied WireGuard peer set")
    result = [_peer(row, live[row["id"]]) for row in rows]
    networks = [ip_network(route) for peer in result for route in peer.routes]
    for index, net in enumerate(networks):
        if any(other.version == net.version and other.overlaps(net) for other in networks[:index]):
            raise SnapshotMismatch("Overlapping peer routes")
    return result
