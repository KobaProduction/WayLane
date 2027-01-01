"""Secret-safe REALITY/VLESS native listener editor adapter for saved BlazeCore Core.

Existing listeners retain their protected material. An explicit switch to
subscription access replaces the static VLESS UUID on a single target.
"""

import base64
import binascii
import re
from copy import deepcopy
from ipaddress import IPv4Address, ip_address
from uuid import UUID

from app.core_configs_catalog.domain import _operator_listener_name
from app.core_configs_catalog.domain.routing_rules import blocked_fallback

_HOST_PART = re.compile(r"^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$", re.ASCII)
_SHORT_ID = re.compile(r"^(?:[0-9a-f]{2}){1,8}$", re.ASCII)
_PRIVATE = re.compile(r"^[A-Za-z0-9_-]{43}$", re.ASCII)


def _ipv4_bind(host: str, port: int) -> str:
    try:
        parsed = ip_address(host)
    except (ValueError, TypeError):
        raise ValueError("REALITY bind must use literal IPv4") from None
    if not isinstance(parsed, IPv4Address) or parsed.is_multicast:
        raise ValueError("REALITY bind must use supported IPv4")
    if not 1024 <= port <= 65535:
        raise ValueError("REALITY TCP port must be 1024–65535")
    return f"{parsed}:{port}"


def _dns(name: str) -> str:
    if not isinstance(name, str) or not name or len(name) > 253 or name.lower() != name:
        raise ValueError("REALITY SNI must use lowercase DNS hostname")
    if not all(_HOST_PART.fullmatch(label) for label in name.split(".")) or "." not in name:
        raise ValueError("REALITY SNI must use a valid domain name")
    return name


def _destination(value: str) -> str:
    if not isinstance(value, str) or ":" not in value:
        raise ValueError("REALITY destination must contain a host:port")
    host, _, port = value.rpartition(":")
    _dns(host)
    if not port.isascii() or not port.isdigit() or not 1 <= int(port) <= 65535:
        raise ValueError("REALITY destination port must be 1–65535")
    return value


def _private_key(value: str) -> str:
    if not isinstance(value, str) or not _PRIVATE.fullmatch(value):
        raise ValueError("REALITY private key must be 32 bytes in URL-safe base64")
    try:
        decoded = base64.urlsafe_b64decode(value + "=")
    except (ValueError, binascii.Error):
        raise ValueError("REALITY private key is not URL-safe base64") from None
    if len(decoded) != 32 or base64.urlsafe_b64encode(decoded).decode().rstrip("=") != value:
        raise ValueError("REALITY private key is not a canonical 32-byte value")
    return value


def _client_uuid(value: str | None) -> str:
    try:
        parsed = UUID(value)
    except (ValueError, TypeError, AttributeError):
        raise ValueError("REALITY VLESS user ID must be a UUID") from None
    if parsed.version != 4 or str(parsed) != value:
        raise ValueError("REALITY VLESS user ID must be a canonical UUIDv4")
    return value


def _vless_access(user_id: str | None, managed_users: bool) -> dict:
    if managed_users and user_id is not None:
        raise ValueError("Managed VLESS does not accept a static UUID")
    access = {"managed_users": True} if managed_users else {"user_id": _client_uuid(user_id)}
    return {"type": "vless", **access, "udp_enabled": True}


def native_reality_entry(*, name: str, bind_host: str, port: int, sni: str,
                         destination: str, private_key: str, short_id: str,
                         vless_user_id: str | None = None, managed_users: bool = False) -> dict:
    _operator_listener_name(name)
    address = _ipv4_bind(bind_host, port)
    hostname = _dns(sni)
    if not isinstance(short_id, str) or not _SHORT_ID.fullmatch(short_id):
        raise ValueError("REALITY short ID must be 2–16 lowercase hexadecimal characters")
    return {
        "name": name, "address": address, "transport": "tcp",
        "protocol": {"type": "tls", "reality_targets": {
            hostname: {
                "private_key": _private_key(private_key), "short_ids": [short_id],
                "dest": _destination(destination),
                "protocol": _vless_access(vless_user_id, managed_users),
            },
        }},
        "rules": [blocked_fallback()],
    }


def _editor_vless(target: dict, allow_xhttp: bool) -> dict | None:
    inner = target.get("protocol") if isinstance(target, dict) else None
    if not isinstance(inner, dict):
        return None
    if allow_xhttp and inner.get("type") == "xhttp":
        if set(inner) - {"type", "protocol", "mode", "path"} or inner.get("mode") not in ("auto", "stream-up", "packet-up"):
            return None
        if not isinstance(inner.get("path"), str) or not inner["path"].startswith("/"):
            return None
        inner = inner.get("protocol")
        if not isinstance(inner, dict) or set(inner) - {"type", "user_id", "managed_users", "udp_enabled"}:
            return None
    return inner if inner.get("type") == "vless" else None


def editable_reality_listener(entry: dict, *, allow_xhttp: bool = False) -> bool:
    """Only the access editor may handle XHTTP. Direct TCP host rendering must never flatten it."""
    if not isinstance(entry, dict) or not isinstance(entry.get("name"), str):
        return False
    protocol = entry.get("protocol")
    if not isinstance(protocol, dict) or protocol.get("type") != "tls":
        return False
    targets = protocol.get("reality_targets")
    if not isinstance(targets, dict) or not targets:
        return False
    if any(key in protocol for key in ("sni_targets", "tls_targets", "default_target")):
        return False
    nested = allow_xhttp and len(targets) == 1 and set(protocol) == {"type", "reality_targets"}
    if any(_editor_vless(target, nested) is None for target in targets.values()):
        return False
    try:
        host, port = entry["address"].rsplit(":", 1)
        _ipv4_bind(host, int(port))
    except (KeyError, ValueError, TypeError, AttributeError):
        return False
    return entry.get("transport", "tcp") == "tcp"


def public_reality_listeners(entries: list[dict]) -> list[dict]:
    """Public editor DTO never returns SNI, destination, short ID, key or UUID."""
    result = []
    for entry in entries:
        if not editable_reality_listener(entry, allow_xhttp=True):
            continue
        bind_host, port = entry["address"].rsplit(":", 1)
        targets = entry["protocol"]["reality_targets"].values()
        result.append({
            "name": entry["name"], "bind_host": bind_host, "port": int(port),
            "target_count": len(entry["protocol"]["reality_targets"]),
            "managed_users": all(_editor_vless(target, True).get("managed_users") is True for target in targets),
            "has_private_key": any(bool(target.get("private_key")) for target in targets),
        })
    return result


def change_reality_listener(entries: list[dict], *, name: str, bind_host: str,
                            port: int, managed_users: bool = False) -> list[dict]:
    target_indexes = [index for index, value in enumerate(entries)
                      if value.get("name") == name and editable_reality_listener(value, allow_xhttp=True)]
    if len(target_indexes) != 1:
        raise ValueError("Native REALITY listener cannot be edited safely")
    address = _ipv4_bind(bind_host, port)
    updated = deepcopy(entries)
    updated[target_indexes[0]]["address"] = address
    if managed_users:
        _enable_subscription_access(updated[target_indexes[0]])
    return updated


def _enable_subscription_access(entry: dict) -> None:
    targets = entry["protocol"]["reality_targets"]
    if len(targets) != 1:
        raise ValueError("Managed REALITY requires a single target")
    leaf = _editor_vless(next(iter(targets.values())), True)
    if leaf is None:
        raise ValueError("Managed REALITY requires a VLESS target")
    leaf.pop("user_id", None)
    leaf["managed_users"] = True
