"""Secret-safe editor projections and constrained WireGuard/AWG native document patches.

These transformations only modify operator-owned saved Core documents.  They
never read private keys into HTTP responses or modify an applied Node profile.
"""

from copy import deepcopy
from ipaddress import IPv4Address, ip_address, ip_interface, ip_network
from typing import NotRequired, TypedDict

from app.core_configs_catalog.domain import _operator_listener_name
from app.core_configs_catalog.domain.routing_rules import blocked_fallback

_AMNEZIA_FIELDS = frozenset({"version", "s1", "s2", "h1", "h2", "h3", "h4"})


class PublicWireguardPeer(TypedDict):
    index: int
    allowed_ip: str
    has_pre_shared_key: bool
    preset_fields: NotRequired[list[str]]


class PublicWireguardPeers(TypedDict):
    name: str
    editable: bool
    peer_count: int
    can_remove_last: NotRequired[bool]
    peers: list[PublicWireguardPeer]


def _bind(host: str, port: int) -> str:
    try:
        address = ip_address(host)
    except (ValueError, TypeError):
        raise ValueError("WireGuard bind host must be an IPv4 address") from None
    if not isinstance(address, IPv4Address) or address.is_multicast or (address.is_unspecified and host != "0.0.0.0"):
        raise ValueError("WireGuard bind host must be a supported IPv4 address")
    if not 1024 <= port <= 65535:
        raise ValueError("WireGuard UDP port must be 1024–65535")
    return f"{address}:{port}"


def _cidr(value: str, *, is_interface: bool = False) -> str:
    if not isinstance(value, str) or not value or value.strip() != value or "/" not in value:
        raise ValueError("WireGuard address must be a canonical CIDR value")
    try:
        result = ip_interface(value) if is_interface else ip_network(value, strict=True)
    except ValueError:
        raise ValueError("WireGuard address must be a valid CIDR value") from None
    if str(result) != value:
        raise ValueError("WireGuard CIDR must use canonical notation")
    return str(result)


def _key(value: str) -> str:
    """Strict base64 for X25519/WireGuard keys; never store sample placeholders."""
    import base64
    import binascii

    if not isinstance(value, str):
        raise TypeError("WireGuard key must be 32 bytes encoded as base64")
    try:
        decoded = base64.b64decode(value, validate=True)
    except (ValueError, binascii.Error):
        raise ValueError("WireGuard key must be 32 bytes encoded as base64") from None
    if len(decoded) != 32 or base64.b64encode(decoded).decode() != value:
        raise ValueError("WireGuard key must be 32 bytes encoded as base64")
    return value


def _amnezia(value: dict | None) -> dict | None:
    if value is None:
        return None
    if not isinstance(value, dict) or set(value) != _AMNEZIA_FIELDS or value.get("version") != "3.1":
        raise ValueError("Only complete AmneziaWG 3.1 settings are supported")
    for key in ("s1", "s2"):
        if type(value[key]) is not int or not 0 <= value[key] <= 1024:
            raise ValueError("Invalid AWG junk packet setting")
    h_values = [value[key] for key in ("h1", "h2", "h3", "h4")]
    if any(type(number) is not int or not 1 <= number <= 2**32 - 1 for number in h_values):
        raise ValueError("Invalid AWG header settings")
    if len(set(h_values)) != 4:
        raise ValueError("AWG header identifiers must be distinct")
    return dict(value)


def public_hop_amnezia(route: list[dict]) -> dict[str, dict]:
    """Only expose validated obfuscation parameters, indexed in the order of the chain."""
    settings = {}
    for index, hop in enumerate(route):
        protocol = hop.get("protocol")
        if not isinstance(protocol, dict) or protocol.get("type") != "wireguard":
            continue
        try:
            values = _amnezia(protocol.get("amnezia"))
        except ValueError:
            continue
        if values is not None:
            settings[str(index)] = values
    return settings


def default_tunnel_rules() -> list[dict]:
    """Restrict local destinations independently of each peer's source addresses."""
    local = [
        "0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16",
        "172.16.0.0/12", "192.168.0.0/16", "224.0.0.0/4", "::/128", "::1/128",
        "fc00::/7", "fe80::/10", "ff00::/8",
    ]
    return [
        {"conditions": {"ip_cidr": local}, "action": "block"},
        blocked_fallback(),
    ]


def _initial_peers(public_key: str | None, allowed_ip: str | None, psk: str | None) -> list[dict]:
    if public_key is None and allowed_ip is None and psk is None:
        return []
    if not public_key or not allowed_ip:
        raise ValueError("A manual WireGuard peer requires a public key and allowed IP")
    peer = {"public_key": _key(public_key), "allowed_ips": [_cidr(allowed_ip)]}
    if psk is not None:
        peer["pre_shared_key"] = _key(psk)
    return [peer]


def new_wg_listener(*, name: str, bind_host: str, port: int,
                    private_key: str, address: str, peer_public_key: str | None = None,
                    peer_allowed_ip: str | None = None, mtu: int, amnezia: dict | None,
                    peer_pre_shared_key: str | None = None) -> dict:
    """Create a subscriber listener with an optional static peer."""
    _operator_listener_name(name)
    bind_address = _bind(bind_host, port)
    if not 576 <= mtu <= 9000:
        raise ValueError("WireGuard MTU must be between 576 and 9000")
    return {
        "name": name,
        "address": bind_address,
        "transport": "udp",
        "protocol": {
            "type": "wireguard",
            "private_key": _key(private_key), "addresses": [_cidr(address, is_interface=True)],
            "mtu": mtu,
            "peers": _initial_peers(peer_public_key, peer_allowed_ip, peer_pre_shared_key),
            **({"amnezia": _amnezia(amnezia)} if amnezia is not None else {}),
        },
        "rules": default_tunnel_rules(),
    }


def editable_wg_listener(entry: dict) -> bool:
    """Only a named, bound, unambiguous WG listener may use safe field patches."""
    if not isinstance(entry, dict) or not isinstance(entry.get("name"), str):
        return False
    protocol = entry.get("protocol")
    if not isinstance(protocol, dict) or protocol.get("type") != "wireguard":
        return False
    if entry.get("transport", "udp") != "udp" or "peer_client_chain" in protocol:
        return False
    if not isinstance(protocol.get("peers"), list):
        return False
    try:
        host, port = entry["address"].rsplit(":", 1)
        _bind(host, int(port))
        if "amnezia" in protocol:
            _amnezia(protocol["amnezia"])
    except (KeyError, ValueError, TypeError, AttributeError):
        return False
    return True


def public_wg_listeners(entries: list[dict]) -> list[dict]:
    """A complete non-credential read projection for the visual form."""
    result = []
    for entry in entries:
        if not editable_wg_listener(entry):
            continue
        protocol = entry["protocol"]
        bind_host, port = entry["address"].rsplit(":", 1)
        result.append({
            "name": entry["name"], "bind_host": bind_host, "port": int(port),
            "mtu": protocol.get("mtu", 1408),
            "addresses": list(protocol.get("addresses") or []),
            "routes": [ip for peer in protocol["peers"] for ip in peer.get("allowed_ips", [])],
            "peer_count": len(protocol["peers"]),
            "has_private_key": bool(protocol.get("private_key")),
            "amnezia": deepcopy(protocol.get("amnezia")),
        })
    return result


def update_wg_listener(entries: list[dict], *, name: str, bind_host: str,
                       port: int, mtu: int, amnezia: dict | None) -> list[dict]:
    """Preserve all old credentials, peer settings and routing rules verbatim."""
    matches = [index for index, entry in enumerate(entries)
               if entry.get("name") == name and editable_wg_listener(entry)]
    if len(matches) != 1:
        raise ValueError("WireGuard listener is not available in the safe visual editor")
    bind_address = _bind(bind_host, port)
    if not 576 <= mtu <= 9000:
        raise ValueError("WireGuard MTU must be between 576 and 9000")
    obfuscation = _amnezia(amnezia)
    changed = deepcopy(entries)
    target = changed[matches[0]]
    target["address"] = bind_address
    target["protocol"]["mtu"] = mtu
    if obfuscation is None:
        target["protocol"].pop("amnezia", None)
    else:
        target["protocol"]["amnezia"] = obfuscation
    return changed


def _owned_peer_networks(peers: list) -> list | None:
    networks = []
    try:
        for peer in peers:
            if not isinstance(peer, dict) or not isinstance(peer.get("allowed_ips"), list):
                return None
            if len(peer["allowed_ips"]) != 1:
                return None
            _key(peer["public_key"])
            networks.append(ip_network(_cidr(peer["allowed_ips"][0])))
    except (ValueError, KeyError, TypeError):
        return None
    return networks


def _owned_masks(rules, peer_count: int) -> list | None:
    if not isinstance(rules, list) or len(rules) != 1 or not isinstance(rules[0], dict):
        return None
    rule = rules[0]
    if rule.get("action") != "allow" or set(rule) - {"action", "masks", "client_chain"}:
        return None
    masks = rule.get("masks")
    return masks if isinstance(masks, list) and len(masks) == peer_count else None


def _independent_policy(entry: dict) -> bool:
    rules = entry.get("rules")
    if "routing" in entry:
        return True
    return bool(isinstance(rules, list) and rules and all(isinstance(rule, dict) and "conditions" in rule for rule in rules)
                and all(rule["conditions"] != {"any_destination": True} for rule in rules[:-1]))


def _sync_owned_masks(listener: dict) -> None:
    if not _independent_policy(listener):
        listener["rules"][0]["masks"] = [peer["allowed_ips"][0] for peer in listener["protocol"]["peers"]]


def editable_wg_peers(entry: dict) -> bool:
    """Peer edits preserve destination policies. Legacy coupled masks must exactly match."""
    if not editable_wg_listener(entry):
        return False
    peers = entry["protocol"]["peers"]
    rules = entry.get("rules")
    if not isinstance(peers, list) or len(peers) > 32:
        return False
    networks = _owned_peer_networks(peers)
    if networks is None:
        return False
    if not _independent_policy(entry) and _owned_masks(rules, len(peers)) != [str(net) for net in networks]:
        return False
    return all(not network.overlaps(other) for idx, network in enumerate(networks)
               for other in networks[idx + 1:])


def _wg_peer_target(entries: list[dict], name: str) -> dict:
    matches = [entry for entry in entries if entry.get("name") == name and editable_wg_peers(entry)]
    if len(matches) != 1:
        raise ValueError("WireGuard peer list is not safely editable; use Native JSON")
    return matches[0]


def public_wg_peers(entries: list[dict], name: str) -> PublicWireguardPeers:
    """Return only peer index, public CIDR and a protected PSK indicator."""
    matches = [entry for entry in entries if entry.get("name") == name and editable_wg_listener(entry)]
    if len(matches) != 1:
        raise ValueError("WireGuard listener is unavailable")
    listener = matches[0]
    editable = editable_wg_peers(listener)
    peer_items = listener["protocol"]["peers"]
    return {
        "name": name, "editable": editable, "peer_count": len(peer_items),
        **({"can_remove_last": True} if _independent_policy(listener) else {}),
        "peers": [{"index": index, "allowed_ip": peer["allowed_ips"][0],
                   "has_pre_shared_key": bool(peer.get("pre_shared_key"))}
                  for index, peer in enumerate(peer_items)
                  if editable],
    }


def _no_peer_overlap(peers: list[dict], candidate: str, *, skip: int | None = None) -> None:
    proposed = ip_network(candidate)
    for index, peer in enumerate(peers):
        if index == skip:
            continue
        for subnet in peer.get("allowed_ips", []):
            if proposed.overlaps(ip_network(subnet)):
                raise ValueError("WireGuard AllowedIPs overlaps another peer")


def _new_wg_peer(peers: list[dict], cidr: str, public_key: str | None,
                 pre_shared_key: str | None, clear_pre_shared_key: bool) -> dict:
    if clear_pre_shared_key:
        raise ValueError("New WireGuard peers have no preshared key to clear")
    if len(peers) >= 32:
        raise ValueError("WireGuard visual editor supports up to 32 peers")
    if public_key is None:
        raise ValueError("New WireGuard peer requires a public key")
    key = _key(public_key)
    if any(peer["public_key"] == key for peer in peers):
        raise ValueError("WireGuard peer public key is already configured")
    _no_peer_overlap(peers, cidr)
    peer = {"public_key": key, "allowed_ips": [cidr]}
    if pre_shared_key is not None:
        peer["pre_shared_key"] = _key(pre_shared_key)
    return peer


def _update_wg_peer(peers: list[dict], index: int, cidr: str, public_key: str | None,
                    pre_shared_key: str | None, clear_pre_shared_key: bool) -> None:
    if type(index) is not int or not 0 <= index < len(peers):
        raise ValueError("WireGuard peer position no longer exists")
    if public_key is not None:
        raise ValueError("Editing a peer cannot replace its public key")
    _no_peer_overlap(peers, cidr, skip=index)
    peer = peers[index]
    peer["allowed_ips"] = [cidr]
    if pre_shared_key is not None:
        peer["pre_shared_key"] = _key(pre_shared_key)
    elif clear_pre_shared_key:
        peer.pop("pre_shared_key", None)


def change_wg_peer(entries: list[dict], *, name: str, index: int | None,
                   allowed_ip: str, public_key: str | None = None,
                   pre_shared_key: str | None = None, clear_pre_shared_key: bool = False) -> list[dict]:
    """Insert or edit a peer, preserving PSK unless explicitly replaced or cleared."""
    result = deepcopy(entries)
    listener = _wg_peer_target(result, name)
    peers = listener["protocol"]["peers"]
    cidr = _cidr(allowed_ip)
    if ip_network(cidr).version != 4:
        raise ValueError("Native visual WireGuard peers require IPv4 CIDR")
    if clear_pre_shared_key and pre_shared_key is not None:
        raise ValueError("Cannot replace and clear the same WireGuard preshared key")
    if index is None:
        peers.append(_new_wg_peer(peers, cidr, public_key, pre_shared_key, clear_pre_shared_key))
    else:
        _update_wg_peer(peers, index, cidr, public_key, pre_shared_key, clear_pre_shared_key)
    _sync_owned_masks(listener)
    return result


def remove_wg_peer(entries: list[dict], *, name: str, index: int) -> list[dict]:
    """A listener with independent routing can run without any static peers."""
    result = deepcopy(entries)
    listener = _wg_peer_target(result, name)
    peers = listener["protocol"]["peers"]
    if type(index) is not int or not 0 <= index < len(peers):
        raise ValueError("WireGuard peer position no longer exists")
    if len(peers) == 1 and not _independent_policy(listener):
        raise ValueError("Legacy peer masks require at least one peer")
    peers.pop(index)
    _sync_owned_masks(listener)
    return result
