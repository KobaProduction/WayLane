"""Framework-independent saved Core document invariants."""

from dataclasses import dataclass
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


def local_proxy_entry(name: str, kind: str, port: int, username: str, password: str) -> dict:
    """Construct an authenticated loopback listener with explicit DIRECT egress."""
    if kind not in {"mixed", "socks"}:
        raise ValueError("Unsupported local proxy protocol")
    if (not name or len(name) > 128 or name.startswith("waylane-")
            or name.strip() != name or any(ord(char) < 33 or ord(char) == 127 for char in name)):
        raise ValueError("Invalid local listener name")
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
