"""Secret-safe editor projections and constrained WireGuard/AWG native document patches.

These transformations only modify operator-owned saved Core documents.  They
never read private keys into HTTP responses or modify an applied Node profile.
"""

from copy import deepcopy
from ipaddress import IPv4Address, ip_address, ip_interface, ip_network
from typing import NotRequired, TypedDict

from app.core_configs_catalog.domain import _operator_listener_name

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


def new_wg_listener(*, name: str, bind_host: str, port: int,
                    private_key: str, address: str, peer_public_key: str,
                    peer_allowed_ip: str, mtu: int, amnezia: dict | None,
                    peer_pre_shared_key: str | None = None) -> dict:
    """Make a single explicit WG peer listener, matching existing BlazeCore templates."""
    _operator_listener_name(name)
    bind_address = _bind(bind_host, port)
    if not 576 <= mtu <= 9000:
        raise ValueError("WireGuard MTU must be between 576 and 9000")
    return {
        "name": name,
        "address": bind_address,
        "transport": "udp",
        "protocol": {
            "type": "wireguard", "traffic": "raw_ip",
            "private_key": _key(private_key), "addresses": [_cidr(address, is_interface=True)],
            "mtu": mtu,
            "peers": [{"public_key": _key(peer_public_key),
                       "allowed_ips": [_cidr(peer_allowed_ip)],
                       **({"pre_shared_key": _key(peer_pre_shared_key)}
                          if peer_pre_shared_key is not None else {})}],
            **({"amnezia": _amnezia(amnezia)} if amnezia is not None else {}),
        },
        "rules": [{"masks": [_cidr(peer_allowed_ip)], "action": "allow"}],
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
    if not isinstance(protocol.get("peers"), list) or not protocol["peers"]:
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


def _owned_peer_networks(peers: list, masks: list) -> list | None:
    networks = []
    try:
        for index, peer in enumerate(peers):
            if not isinstance(peer, dict) or not isinstance(peer.get("allowed_ips"), list):
                return None
            if len(peer["allowed_ips"]) != 1 or peer["allowed_ips"][0] != masks[index]:
                return None
            _key(peer["public_key"])
            networks.append(ip_network(_cidr(masks[index])))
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


def editable_wg_peers(entry: dict) -> bool:
    """Only a single owned masks/allow rule permits peer-list modifications."""
    if not editable_wg_listener(entry):
        return False
    peers = entry["protocol"]["peers"]
    rules = entry.get("rules")
    if not isinstance(peers, list) or not 1 <= len(peers) <= 32:
        return False
    masks = _owned_masks(rules, len(peers))
    if masks is None:
        return False
    networks = _owned_peer_networks(peers, masks)
    if networks is None:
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
    rule_masks = listener["rules"][0]["masks"]
    if clear_pre_shared_key and pre_shared_key is not None:
        raise ValueError("Cannot replace and clear the same WireGuard preshared key")
    if index is None:
        peers.append(_new_wg_peer(peers, cidr, public_key, pre_shared_key, clear_pre_shared_key))
        rule_masks.append(cidr)
    else:
        _update_wg_peer(peers, index, cidr, public_key, pre_shared_key, clear_pre_shared_key)
        rule_masks[index] = cidr
    return result


def remove_wg_peer(entries: list[dict], *, name: str, index: int) -> list[dict]:
    """Delete only a selected peer and its owned mask; never drop the final peer."""
    result = deepcopy(entries)
    listener = _wg_peer_target(result, name)
    peers = listener["protocol"]["peers"]
    if type(index) is not int or not 0 <= index < len(peers):
        raise ValueError("WireGuard peer position no longer exists")
    if len(peers) == 1:
        raise ValueError("WireGuard listener requires at least one peer")
    peers.pop(index)
    listener["rules"][0]["masks"].pop(index)
    return result
