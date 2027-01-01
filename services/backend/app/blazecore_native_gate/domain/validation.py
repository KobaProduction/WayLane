"""Operator-owned BlazeCore document shape and runtime ownership rules."""

import json
import re
from collections.abc import Callable
from ipaddress import ip_address, ip_interface, ip_network
from typing import Any

from .proxy_accounts import validate_proxy_auth

MAX_NATIVE_BYTES = 90_000
MAX_PEER_ROUTES = 16
NativeEntry = dict[str, Any]


# The managed Node retains ownership of its Unix management sockets, TLS
# subscriber endpoints and grants. Native editor entries can only append
# operator listeners, reusable client groups and inline certificate material.
NATIVE_LISTENER_FIELDS = frozenset({
    "name", "address", "transport", "protocol", "rules", "dns", "sniff",
    "tcp_settings", "quic_settings",
})
NATIVE_GROUP_FIELDS = frozenset({
    "client_group", "type", "default", "client_chains", "client_chain",
    "url", "interval", "timeout", "tolerance", "lazy",
})
NATIVE_PROTOCOLS = frozenset({
    "socks", "mixed", "http", "xhttp", "tls", "wireguard",
    "hysteria2", "tuic", "shadowsocks", "trojan", "vmess", "vless",
    "anytls", "naive", "snell",
})

DOCUMENT_LISTENER_FIELDS = frozenset({
    "name", "address", "transport", "protocol", "rules", "routing", "dns", "sniff",
    "tcp_settings", "quic_settings",
})
DOCUMENT_GROUP_FIELDS = frozenset({
    "client_group", "type", "default", "client_chains", "client_chain",
    "url", "interval", "timeout", "tolerance", "lazy", "probe",
})


def _native_protocol_map(value: Any, lanes: set[str]) -> bool:
    if not isinstance(value, dict) or set(value) - (lanes | {"unmatched"}):
        return False
    unmatched = value.get("unmatched", "pass")
    if not isinstance(unmatched, str) or unmatched not in {"pass", "reject"}:
        return False
    choices = [value[key] for key in lanes if key in value]
    return (any(isinstance(choice, str) for choice in choices)
            and all(isinstance(choice, str) or isinstance(choice, dict)
                    and set(choice) == {"action"} and choice["action"] in {"pass", "reject"}
                    for choice in choices))


def _native_anti_dpi_binding(value: Any) -> bool:
    """Structural mirror of BlazeCore's string / TCP-map / UDP-map serde union."""
    if isinstance(value, str):
        return bool(value)
    if not isinstance(value, dict) or not set(value) <= {"tcp", "udp"}:
        return False
    tcp, udp = value.get("tcp"), value.get("udp")
    if isinstance(tcp, str) and isinstance(udp, str):
        return bool(tcp and udp)
    if isinstance(tcp, dict) and (udp is None or isinstance(udp, str)):
        return _native_protocol_map(tcp, {"tls", "http"})
    if isinstance(udp, dict) and (tcp is None or isinstance(tcp, str) or
                                  _native_protocol_map(tcp, {"tls", "http"})):
        return _native_protocol_map(udp, {"quic", "discord", "stun", "wireguard", "dtls"})
    return False


def _validate_direct_group(entry: NativeEntry) -> None:
    direct = entry.get("client_chain")
    direct_only = direct == "direct" or (isinstance(direct, dict)
                                          and isinstance(direct.get("protocol"), dict)
                                          and direct["protocol"].get("type") == "direct")
    if (set(entry) != {"client_group", "client_chain", "anti_dpi"}
            or not direct_only or not _native_anti_dpi_binding(entry["anti_dpi"])):
        raise ValueError("Anti-DPI named Direct outbound requires a valid profile binding and one Direct hop")


def _native_group(entry: NativeEntry, *, fields: frozenset[str] = NATIVE_GROUP_FIELDS) -> None:
    if "anti_dpi" in entry:
        _validate_direct_group(entry)
        return
    if set(entry) - fields:
        raise ValueError("Unsupported native client group fields")
    if entry.get("type", "round-robin") not in {"round-robin", "selector", "url-test"}:
        raise ValueError("Unsupported native group policy")
    if ("client_chains" in entry) == ("client_chain" in entry):
        raise ValueError("A native group requires one client chain collection")
    chains = entry.get("client_chains", entry.get("client_chain"))
    if not isinstance(chains, (list, dict, str)) or not chains:
        raise ValueError("Native group has no client chains")
    if entry.get("type", "round-robin") != "selector" and "default" in entry:
        raise ValueError("Only selector groups have a default")
    if entry.get("type", "round-robin") != "url-test" and set(entry).intersection({
        "url", "interval", "timeout", "tolerance", "lazy",
    }):
        raise ValueError("URL test settings require a URL test group")


def _check_owned_fields(value, *, managed_leaf=None):
    if isinstance(value, list):
        for child in value:
            _check_owned_fields(child, managed_leaf=managed_leaf)
    elif isinstance(value, dict):
        if ("management_api" in value or "management" in value or "cache_file_path" in value
                or (value.get("managed_users") and value is not managed_leaf)):
            raise ValueError("Management and subscriber grants belong to the node")
        for child in value.values():
            _check_owned_fields(child, managed_leaf=managed_leaf)


def _check_name(value, seen: set[str], *, modern: bool) -> str:
    reserved = ("waylane-", "wl-inline-") if modern else ("waylane-",)
    if not isinstance(value, str) or not value or len(value) > 128 or value.startswith(reserved) or value in seen:
        raise ValueError("Invalid, duplicated or reserved native name")
    seen.add(value)
    return value


def _quic_settings_set(entry: NativeEntry) -> bool:
    settings = entry.get("quic_settings")
    return isinstance(settings, dict) and bool(settings)


def _require_quic_authentication(kind: str, protocol: dict) -> None:
    if kind == "hysteria2" and (not isinstance(protocol.get("password"), str) or not protocol["password"]):
        raise ValueError("Hysteria2 requires authentication")
    if kind == "tuic" and not all(isinstance(protocol.get(key), str) and protocol[key] for key in ("uuid", "password")):
        raise ValueError("TUIC requires UUID and password")


def _check_protocol_transport(kind: str, protocol: dict, transport: str, entry: NativeEntry) -> None:
    if kind == "wireguard":
        if transport != "udp" or not isinstance(protocol.get("peers"), list):
            raise ValueError("WireGuard requires UDP and a peer list")
    elif kind in {"hysteria2", "tuic"}:
        if transport != "quic" or not _quic_settings_set(entry):
            raise ValueError("QUIC listener requires explicit QUIC settings")
        _require_quic_authentication(kind, protocol)
    elif transport == "udp" or (transport == "quic" and kind != "xhttp"):
        raise ValueError("Invalid listener transport for protocol")


def _check_listener_transport(kind: str, protocol: dict, transport: str, entry: NativeEntry) -> None:
    if transport not in {"tcp", "udp", "quic"}:
        raise ValueError("Unsupported native listener transport")
    _check_protocol_transport(kind, protocol, transport, entry)
    if kind == "tls" and not any(
        isinstance(protocol.get(field), dict) and protocol[field]
        for field in ("reality_targets", "tls_targets", "sni_targets", "default_target")
    ):
        raise ValueError("TLS requires explicit targets")
    if transport == "quic" and not _quic_settings_set(entry):
        raise ValueError("QUIC requires explicit settings")


def _parse_listener_address(value):
    address = value if isinstance(value, str) else None
    if address is None:
        raise ValueError("A literal listener address is required")
    try:
        host, port = address.rsplit(":", 1)
        if host.startswith("[") and host.endswith("]"):
            host = host[1:-1]
        elif ":" in host:
            raise ValueError
        return ip_address(host), int(port)
    except (ValueError, TypeError):
        raise ValueError("Invalid native listener address") from None


def _register_socket(ip, port: int, kind: str, transport: str, sockets: set[tuple[str, int]]) -> None:
    socket = ("tcp" if transport == "tcp" else "udp", port)
    if port < 1024 or port > 65535 or socket in sockets:
        raise ValueError("Privileged or conflicting native listener port")
    sockets.add(socket)
    if kind == "xhttp" and not (ip.is_private or ip.is_loopback):
        raise ValueError("Managed XHTTP requires a private listener")
    if kind in {"mixed", "socks", "http"} and not ip.is_loopback:
        raise ValueError("Local proxy must use loopback")


def _xhttp_vless(transport: dict) -> dict | None:
    if set(transport) - {"type", "protocol", "mode", "path"}:
        return None
    if transport.get("mode") not in ("auto", "stream-up", "packet-up"):
        return None
    path = transport.get("path")
    return transport.get("protocol") if isinstance(path, str) and path.startswith("/") else None


def managed_reality_leaf(entry: NativeEntry, *, via_xhttp: bool = False) -> dict | None:
    """One REALITY target grants access only to its direct or XHTTP VLESS child."""
    protocol = entry.get("protocol")
    if not isinstance(protocol, dict) or set(protocol) != {"type", "reality_targets"}:
        return None
    targets = protocol["reality_targets"]
    if protocol["type"] != "tls" or not isinstance(targets, dict) or len(targets) != 1:
        return None
    target = next(iter(targets.values()))
    leaf = target.get("protocol") if isinstance(target, dict) else None
    if isinstance(leaf, dict) and leaf.get("type") == "xhttp":
        leaf = _xhttp_vless(leaf)
    elif via_xhttp:
        return None
    if not isinstance(leaf, dict) or set(leaf) - {"type", "managed_users", "udp_enabled"}:
        return None
    if entry.get("transport", "tcp") != "tcp" or leaf.get("type") != "vless":
        return None
    return leaf if leaf.get("managed_users") is True else None


def _check_document_listener_ownership(entry: NativeEntry, kind: str, protocol: dict) -> None:
    inner = protocol.get("protocol")
    owned = inner if (kind == "xhttp" and isinstance(inner, dict) and inner.get("type") == "vless"
                      and protocol.get("mode") == "packet-up") else None
    if kind == "tls":
        owned = managed_reality_leaf(entry)
        if owned and not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,63}", entry["name"]):
            raise ValueError("Invalid managed REALITY listener name")
    _check_owned_fields(entry, managed_leaf=owned)


def _validate_listener(entry: NativeEntry, sockets: set[tuple[str, int]], *, modern: bool) -> None:
    fields = DOCUMENT_LISTENER_FIELDS if modern else NATIVE_LISTENER_FIELDS
    if set(entry) - fields:
        raise ValueError("Unsupported native listener fields")
    protocol = entry.get("protocol")
    kind = protocol.get("type") if isinstance(protocol, dict) else None
    if kind not in NATIVE_PROTOCOLS:
        raise ValueError("Unsupported native listener protocol")
    if modern:
        _check_document_listener_ownership(entry, kind, protocol)
    transport = entry.get("transport", "udp" if kind == "wireguard" else "tcp")
    validate_proxy_auth(protocol, allow_list=modern)
    _check_listener_transport(kind, protocol, transport, entry)
    address = entry.get("address")
    if kind == "wireguard" and address is None and protocol.get("peer_client_chain") is not None:
        return
    ip, port = _parse_listener_address(address)
    _register_socket(ip, port, kind, transport, sockets)


def _validate_global(entry: NativeEntry, has_global: bool) -> None:
    if has_global or set(entry) != {"global_settings"} or not isinstance(entry["global_settings"], dict):
        raise ValueError("Native configuration allows one global settings entry")
    profiles = entry["global_settings"].get("anti_dpi_profiles", {})
    if not isinstance(profiles, dict) or len(profiles) > 32:
        raise ValueError("Native Anti-DPI profile registry is invalid")
    if any(not isinstance(name, str) or not 1 <= len(name) <= 63
           or not isinstance(value, dict) or not isinstance(value.get("strategy"), str)
           for name, value in profiles.items()):
        raise ValueError("Native Anti-DPI profile registry is invalid")


def _validate_sections(entry: NativeEntry, has_sections: bool) -> None:
    sections = entry["document_sections"]
    if (has_sections or len(entry) != 1 or not isinstance(sections, dict)
            or set(sections) - {"dns", "chains", "rule_sets", "probes", "routing"}
            or any(not isinstance(value, dict) for value in sections.values())):
        raise ValueError("Invalid native sections")


def _validate_pem(entry: NativeEntry, seen: set[str], *, modern: bool) -> None:
    if set(entry) != {"pem", "data"} or not isinstance(entry["data"], str) or not entry["data"]:
        raise ValueError("Only inline named PEM data is permitted")
    _check_name(entry["pem"], seen, modern=modern)


class _EntryValidation:
    def __init__(self, modern: bool, ports: dict[str, int]):
        self.modern = modern
        self.sockets = {("tcp", int(port)) for port in ports.values()}
        self.seen: set[str] = set()
        self.listeners: list[str] = []
        self.has_global = False
        self.has_sections = False

    def add(self, entry: NativeEntry) -> None:
        chosen = entry if isinstance(entry, dict) else None
        if chosen is None:
            raise ValueError("Native entries must be objects")
        if self.modern and "document_sections" in entry:
            _validate_sections(entry, self.has_sections)
            self.has_sections = True
        elif "global_settings" in entry:
            _validate_global(entry, self.has_global)
            self.has_global = True
        elif "pem" in entry:
            _validate_pem(entry, self.seen, modern=self.modern)
        elif "client_group" in entry:
            _check_name(entry["client_group"], self.seen, modern=self.modern)
            _native_group(entry, fields=DOCUMENT_GROUP_FIELDS if self.modern else NATIVE_GROUP_FIELDS)
        else:
            name = _check_name(entry.get("name"), self.seen, modern=self.modern)
            _validate_listener(entry, self.sockets, modern=self.modern)
            self.listeners.append(name)


def _tunnel_addresses(protocol: dict) -> list:
    addresses = protocol.get("addresses", [])
    if not isinstance(addresses, list) or not all(isinstance(value, str) for value in addresses):
        raise ValueError("Invalid WireGuard addresses")
    if len(addresses) > MAX_PEER_ROUTES:
        raise ValueError(f"WireGuard permits at most {MAX_PEER_ROUTES} interface addresses per listener")
    return [ip_interface(address) for address in addresses]


def _tunnel_routes(protocol: dict):
    for peer in protocol["peers"]:
        values = peer.get("allowed_ips", []) if isinstance(peer, dict) else None
        if not isinstance(values, list) or not all(isinstance(value, str) for value in values):
            raise ValueError("Invalid WireGuard peer routes")
        yield from (ip_network(value) for value in values)


def _check_tunnel_ranges(entries: list[NativeEntry]) -> None:
    occupied = []
    routes = []
    for entry in entries:
        protocol = entry.get("protocol")
        if not isinstance(protocol, dict) or protocol.get("type") != "wireguard" or "peer_client_chain" in protocol:
            continue
        for interface in _tunnel_addresses(protocol):
            if any(interface.network.overlaps(other.network) for _, other in occupied):
                raise ValueError("WireGuard and AmneziaWG tunnel ranges must not overlap")
            occupied.append((entry["name"], interface))
        routes.extend((entry["name"], route) for route in _tunnel_routes(protocol))
    _check_peer_ranges(occupied, routes)


def _check_peer_ranges(occupied, routes) -> None:
    seen = []
    for name, route in routes:
        if any(route.overlaps(previous) for previous in seen):
            raise ValueError("WireGuard peer ranges overlap")
        for owner, interface in occupied:
            _check_peer_route(name, route, owner, interface)
        seen.append(route)


def _check_peer_route(name, route, owner, interface) -> None:
    if not route.overlaps(interface.network):
        return
    if owner != name:
        raise ValueError("WireGuard peer range overlaps another server")
    if route.num_addresses > 1:
        raise ValueError("WireGuard peer range overlaps the automatic device pool")
    if interface.ip in route:
        raise ValueError("WireGuard peer address conflicts with server address")


def validate_entry_shapes(entries: list[NativeEntry], ports: dict[str, int], *, modern: bool) -> list[str]:
    if not isinstance(entries, list) or len(entries) > 32:
        raise ValueError("Too many native configuration entries")
    try:
        raw = json.dumps(entries, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    except (ValueError, TypeError):
        raise ValueError("Invalid native JSON") from None
    if len(raw.encode("utf-8")) > MAX_NATIVE_BYTES:
        raise ValueError("Native configuration is too large")
    state = _EntryValidation(modern, ports)
    for entry in entries:
        state.add(entry)
    _check_tunnel_ranges(entries)
    return sorted(state.listeners)


def _validate_rule(rule, allowed_automatic: Callable[[dict], bool]) -> None:
    candidate = rule if isinstance(rule, dict) else None
    if candidate is None:
        raise ValueError("Invalid native rule")
    if "anti_dpi_auto" in rule and not allowed_automatic(rule):
        raise ValueError("Invalid automatic profile binding")
    if "anti_dpi" not in rule:
        return
    if (not isinstance(rule["anti_dpi"], str) or rule.get("action") != "allow"
            or rule.get("client_chain", "direct") not in ("direct", {"protocol": {"type": "direct"}})
            or "client_chains" in rule):
        raise ValueError("Invalid direct profile binding")


def validate_rule_bindings(entries: list[NativeEntry], allowed_automatic: Callable[[dict], bool]) -> None:
    for entry in entries:
        for rule in entry.get("rules", []):
            _validate_rule(rule, allowed_automatic)
