"""Pure fences and output projection for Xray resources."""

import json
from dataclasses import dataclass, field
from datetime import datetime


@dataclass(frozen=True)
class RefreshCandidate:
    generation: int
    has_configuration: bool
    runtime_status: str
    action: str = ""
    manual_sync_blocked: bool = False


@dataclass(frozen=True)
class Refresh:
    generation: int
    updated_at: datetime

    def values(self):
        return {
            "generation": self.generation, "action": "reconfigure",
            "runtime_status": "pending", "last_error": None, "updated_at": self.updated_at,
        }


def refresh_generation(candidate: RefreshCandidate | None) -> int | None:
    # Do not let a background refresh replace an explicit operation in flight.
    if candidate is None or not candidate.has_configuration:
        return None
    if candidate.runtime_status in {"stopped", "disabled"} or candidate.action == "stop":
        return None
    if candidate.runtime_status == "pending" and candidate.action in {"deploy", "update", "restart"}:
        return None
    if candidate.manual_sync_blocked:
        return None
    return candidate.generation + 1


class Conflict(ValueError):
    """The node, resource, or expected generation cannot be changed."""


class InvalidResource(ValueError):
    """A requested resource or saved configuration is invalid."""


class ResourceMissing(ValueError):
    """No requested binding or preset exists."""


@dataclass(frozen=True)
class Snapshot:
    generation: int
    status: str
    config: dict | None = field(repr=False)


def checked_mutable(current: Snapshot | None, expected: int) -> Snapshot:
    if current is None or not isinstance(current.config, dict):
        raise Conflict("Xray must be configured first")
    if current.generation != expected or current.status == "pending":
        raise Conflict("Xray state is stale or a change is pending")
    if current.status in {"stopped", "disabled"}:
        raise Conflict("Xray is stopped; explicitly start it before applying resources")
    return current


def checked_users(current: Snapshot | None, expected: int) -> Snapshot:
    if current is None or not current.config:
        raise Conflict("Xray must be deployed before synchronizing users")
    if current.generation != expected:
        raise Conflict("Stale Xray generation; reload status")
    if current.status in {"disabled", "pending"}:
        raise Conflict("Previous Xray operation still pending")
    return current


def checked_inbound(inbound: dict | None, protocols: frozenset[str]):
    if inbound is None or inbound.get("protocol") not in protocols:
        raise InvalidResource("Subscription sync currently supports VLESS, VMess and Trojan inbounds")
    settings = inbound.get("settings")
    if not isinstance(settings, dict) or settings.get("clients") not in (None, []):
        raise Conflict("Clear manually managed clients before enabling subscription sync")


def inbound_view(config: dict | None) -> list:
    if not isinstance(config, dict):
        return []
    return [summarize_inbound(inbound) for inbound in config.get("inbounds", []) if isinstance(inbound, dict)]


def summarize_inbound(inbound):
    protocol = inbound.get("protocol")
    settings = inbound.get("settings") or {}
    users = settings.get("accounts" if protocol == "socks" else "clients", [])
    if not isinstance(users, list):
        users = []
    identities = [
        user.get("user" if protocol == "socks" else "email")
        or (user.get("id") if protocol in {"vless", "vmess"} else None)
        for user in users if isinstance(user, dict)
    ]
    stream = inbound.get("streamSettings")
    return {"tag": inbound.get("tag"), "protocol": protocol, "port": inbound.get("port"),
            "security": stream.get("security") if isinstance(stream, dict) else None,
            "user_count": len(users), "identities": [name for name in identities if isinstance(name, str)]}


@dataclass(frozen=True)
class TLSBinding:
    node: str
    tag: str
    expected_generation: int
    preset: str


@dataclass(frozen=True)
class TargetNode:
    node: str
    name: str
    source: int | None
    generation: int
    status: str
    config: dict | None = field(repr=False)

    def targets(self):
        if not isinstance(self.config, dict):
            return []
        return [
            {"node_uuid": self.node, "node_name": self.name, "inbound_tag": tag, "core_id": self.source,
             "generation": self.generation, "runtime_status": self.status}
            for inbound in self.config.get("inbounds", [])
            if (tag := tls_tag(inbound))
        ]


def xray_tls_inbound(config: dict, tag: str) -> bool:
    return any(isinstance(item, dict) and item.get("tag") == tag
               and (item.get("streamSettings") or {}).get("security") == "tls"
               for item in config.get("inbounds", []))


def tls_tag(inbound) -> str | None:
    if not isinstance(inbound, dict):
        return None
    stream = inbound.get("streamSettings")
    if not isinstance(stream, dict) or stream.get("security") != "tls":
        return None
    tag = inbound.get("tag")
    return tag if isinstance(tag, str) and tag else None


def _has_proxy_password_auth(accounts) -> bool:
    return isinstance(accounts, list) and bool(accounts) and all(
        isinstance(item, dict) and isinstance(item.get("user"), str) and item["user"]
        and isinstance(item.get("pass"), str) and item["pass"]
        for item in accounts
    )


def _check_proxy_exposure(inbound: dict) -> None:
    protocol = inbound.get("protocol")
    if protocol not in {"http", "socks", "mixed"}:
        return
    listen = str(inbound.get("listen") or "0.0.0.0").strip().lower()
    if listen in {"127.0.0.1", "::1", "localhost"}:
        return
    settings = inbound.get("settings") or {}
    options = settings if isinstance(settings, dict) else None
    if options is None:
        raise ValueError("Public HTTP/SOCKS proxy settings must be an object")
    protected = protocol != "mixed" and _has_proxy_password_auth(options.get("accounts"))
    if protocol == "socks":
        protected = protected and options.get("auth") == "password"
    if not protected:
        raise ValueError(
            "Refusing public unauthenticated HTTP/SOCKS proxy; bind to loopback "
            "or configure explicit per-user authentication"
        )


def validate_local_proxy_exposure(config: dict) -> None:
    """Check password protection for public local-proxy listeners before deployment."""
    for inbound in config.get("inbounds", []):
        if isinstance(inbound, dict):
            _check_proxy_exposure(inbound)

def validate_editor_core(config: dict | str) -> dict:
    """Check the saved Xray source offline; this does not execute the engine."""
    source = json.loads(config) if isinstance(config, str) else config
    if (not isinstance(source, dict) or
            not isinstance(source.get("inbounds"), list) or
            not isinstance(source.get("outbounds"), list) or
            len(json.dumps(source, ensure_ascii=False).encode()) > 512_000):
        raise ValueError("Saved Xray Core Editor profile must contain valid inbounds/outbounds <= 500 KiB")
    validate_local_proxy_exposure(source)
    return source
