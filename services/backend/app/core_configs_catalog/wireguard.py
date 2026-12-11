"""Secret-safe editor projections and constrained WireGuard/AWG native document patches.

These transformations only modify operator-owned saved Core documents.  They
never read private keys into HTTP responses or modify an applied Node profile.
"""

from copy import deepcopy
from ipaddress import IPv4Address, ip_address, ip_interface, ip_network

from app.core_configs_catalog.domain import _operator_listener_name

_AMNEZIA_FIELDS = frozenset({"version", "s1", "s2", "h1", "h2", "h3", "h4"})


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


def new_wg_listener(*, name: str, bind_host: str, port: int,
                    private_key: str, address: str, peer_public_key: str,
                    peer_allowed_ip: str, mtu: int, amnezia: dict | None) -> dict:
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
                       "allowed_ips": [_cidr(peer_allowed_ip)]}],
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
