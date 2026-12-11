"""Framework-independent saved Core document invariants."""

from copy import deepcopy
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


def _native_egress_protocols(value: Any, depth: int = 0) -> set[str]:
    """Expose protocol labels, never addresses, keys or chain contents."""
    if depth > 8:
        return set()
    if isinstance(value, list):
        return set().union(*(_native_egress_protocols(child, depth + 1) for child in value)) if value else set()
    if not isinstance(value, dict):
        return set()
    if isinstance(value.get("type"), str):
        kind = value["type"]
        result = {kind} if kind in {"wireguard", "reality", "vless", "xhttp", "socks", "http", "tls",
                                    "trojan", "hysteria2", "shadowsocks", "direct", "vmess", "tuic"} else set()
        return result | _native_egress_protocols(value.get("protocol"), depth + 1)
    protocol = value.get("protocol")
    if isinstance(protocol, dict):
        return _native_egress_protocols(protocol, depth + 1)
    result: set[str] = set()
    for key in ("chain", "client_chain", "client_chains", "pool"):
        if key in value:
            result |= _native_egress_protocols(value[key], depth + 1)
    return result


def _native_route_rule(entry: dict) -> dict | None:
    """Only a single, clear allow route is safe for typed rule linking."""
    rules = entry.get("rules")
    if not isinstance(rules, list) or len(rules) != 1 or not isinstance(rules[0], dict):
        return None
    rule = rules[0]
    if rule.get("action") != "allow" or "client_chains" in rule:
        return None
    conditions = rule.get("conditions")
    if not (isinstance(conditions, dict) and conditions == {"any_destination": True}) \
            and "mask" not in rule and "masks" not in rule:
        return None
    route = rule.get("client_chain")
    if route is None or isinstance(route, str):
        return rule
    if route == {"protocol": {"type": "direct"}}:
        return rule
    return None


def public_native_routes(entries: list[dict]) -> dict:
    """Build a credential-free routing topology for the PasarGuard editor."""
    groups = [{
        "name": entry["client_group"], "strategy": entry.get("type", "round-robin"),
        "protocols": sorted(_native_egress_protocols(entry.get("client_chains", entry.get("client_chain")))),
    } for entry in entries if isinstance(entry, dict) and isinstance(entry.get("client_group"), str)]
    group_names = {group["name"] for group in groups}
    inbounds = []
    for entry in entries:
        if not isinstance(entry, dict) or not isinstance(entry.get("name"), str):
            continue
        protocol = entry.get("protocol")
        rule = _native_route_rule(entry)
        chain = rule.get("client_chain") if rule is not None else None
        mode = ("group" if isinstance(chain, str) else
                "unassigned" if rule is not None and chain is None else
                "direct" if rule is not None else "custom")
        inbounds.append({
            "name": entry["name"],
            "protocol": protocol.get("type", "unknown") if isinstance(protocol, dict) else "unknown",
            "editable": rule is not None,
            "mode": mode,
            "group_name": chain if isinstance(chain, str) else None,
            "missing_group": isinstance(chain, str) and chain not in group_names,
        })
    return {"groups": groups, "inbounds": inbounds}


def linked_native_route(entries: list[dict], inbound_name: str,
                        mode: str, group_name: str | None) -> list[dict]:
    """Rebind one supported rule, preserving all other native entries and secrets."""
    if mode not in {"direct", "group"}:
        raise ValueError("Unsupported native routing destination")
    if mode == "direct" and group_name is not None:
        raise ValueError("DIRECT route cannot refer to a client group")
    if mode == "group" and (not isinstance(group_name, str) or not group_name):
        raise ValueError("A saved egress group is required")
    targets = [entry for entry in entries if entry.get("name") == inbound_name]
    if len(targets) != 1 or _native_route_rule(targets[0]) is None:
        raise ValueError("Native inbound has no editable single allow rule")
    if mode == "group" and not any(entry.get("client_group") == group_name for entry in entries):
        raise ValueError("Selected egress group does not exist in this document")
    changed = deepcopy(entries)
    rule = next(entry for entry in changed if entry.get("name") == inbound_name)["rules"][0]
    rule["client_chain"] = group_name if mode == "group" else {"protocol": {"type": "direct"}}
    return changed
