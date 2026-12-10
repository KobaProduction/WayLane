"""Framework-independent saved Core document invariants."""

from dataclasses import dataclass
from ipaddress import IPv4Address, ip_address, ip_network
from typing import Any


@dataclass(frozen=True)
class SavedConfigSummary:
    id: str
    name: str
    revision: int
    native_summary: dict[str, Any]


def configuration_name(value: str) -> str:
    name = value.strip()
    if not name or len(name) > 128 or any(ord(char) < 32 for char in name):
        raise ValueError("Configuration name must be 1–128 printable characters")
    return name


def _operator_listener_name(name: str) -> None:
    if (not name or len(name) > 128 or name.startswith("waylane-")
            or name.strip() != name or any(ord(char) < 33 or ord(char) == 127 for char in name)):
        raise ValueError("Invalid native listener name")


def local_proxy_entry(name: str, kind: str, port: int, username: str, password: str) -> dict:
    """Construct an authenticated loopback listener with explicit DIRECT egress."""
    if kind not in {"mixed", "socks"}:
        raise ValueError("Unsupported local proxy protocol")
    _operator_listener_name(name)
    if not (1024 <= port <= 65535):
        raise ValueError("Invalid local listener port")
    if not 1 <= len(username.encode()) <= 255 or not 1 <= len(password.encode()) <= 255:
        raise ValueError("Local proxy credentials must contain 1–255 bytes")
    return {
        "name": name, "address": f"127.0.0.1:{port}", "transport": "tcp",
        "protocol": {"type": kind, "username": username, "password": password, "udp_enabled": False},
        "rules": [{"conditions": {"any_destination": True}, "action": "allow",
                   "client_chain": {"protocol": {"type": "direct"}}}],
    }


def public_local_proxies(entries: list[dict]) -> list[dict]:
    """Authorized editor projection, never return credential material."""
    result = []
    for entry in entries:
        protocol = entry.get("protocol")
        if not isinstance(protocol, dict) or protocol.get("type") not in {"mixed", "socks"}:
            continue
        result.append({
            "name": entry["name"], "kind": protocol["type"], "address": entry["address"],
            "has_credentials": bool(protocol.get("username") and protocol.get("password")),
        })
    return result


_PRIVATE_IPV4 = tuple(ip_network(cidr) for cidr in (
    "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "127.0.0.0/8",
))


def managed_xhttp_fields(bind_host: str, port: int, path: str) -> tuple[str, str]:
    """Keep the typed XHTTP listener private and use an unambiguous HTTP path."""
    try:
        ip = ip_address(bind_host)
    except ValueError:
        raise ValueError("XHTTP bind address must be a literal private IPv4 address") from None
    if not isinstance(ip, IPv4Address) or not any(ip in prefix for prefix in _PRIVATE_IPV4):
        raise ValueError("XHTTP must bind to loopback or RFC1918 private IPv4")
    if not 1024 <= port <= 65535:
        raise ValueError("XHTTP listener port must be 1024–65535")
    if (not path.startswith("/") or len(path) > 256 or "//" in path
            or any(ord(char) <= 32 or ord(char) >= 127 or char in "?#" for char in path)):
        raise ValueError("XHTTP path must be a printable absolute HTTP path")
    return f"{ip}:{port}", path


def managed_xhttp_entry(name: str, bind_host: str, port: int, path: str) -> dict:
    """Create a private packet-up VLESS listener; public TLS ingress is separate."""
    _operator_listener_name(name)
    address, validated_path = managed_xhttp_fields(bind_host, port, path)
    return {
        "name": name, "address": address, "transport": "tcp",
        "protocol": {
            "type": "xhttp", "path": validated_path, "mode": "packet-up",
            "protocol": {"type": "vless", "managed_users": True,
                         "decryption": "none", "udp_enabled": False},
        },
        "rules": [{"conditions": {"any_destination": True}, "action": "allow",
                   "client_chain": {"protocol": {"type": "direct"}}}],
    }


def editable_managed_xhttp(entry: dict) -> bool:
    """Only TCP packet-up VLESS with managed users belongs in this typed form."""
    protocol = entry.get("protocol")
    if entry.get("transport", "tcp") != "tcp" or not isinstance(protocol, dict):
        return False
    inner = protocol.get("protocol")
    return (protocol.get("type") == "xhttp" and protocol.get("mode") == "packet-up"
            and isinstance(inner, dict) and inner.get("type") == "vless"
            and inner.get("managed_users") is True)


def public_managed_xhttp(entries: list[dict]) -> list[dict]:
    """Non-secret editor projection; keep private VLESS decryption write-only."""
    result = []
    for entry in entries:
        if not editable_managed_xhttp(entry):
            continue
        protocol = entry["protocol"]
        inner = protocol["protocol"]
        address = entry.get("address", "")
        try:
            bind_host, port = address.rsplit(":", 1)
            if not isinstance(ip_address(bind_host), IPv4Address):
                continue
        except (ValueError, AttributeError):
            continue
        result.append({
            "name": entry["name"], "bind_host": bind_host, "port": int(port),
            "path": protocol.get("path", ""),
            "has_private_decryption": inner.get("decryption", "none") != "none",
        })
    return result
