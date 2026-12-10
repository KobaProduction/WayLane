"""Operator-edited BlazeCore JSON; no Xray converter or source dependency.

The full native listener graph is encrypted at rest. The plaintext is returned
only by the explicit privileged editor endpoint and never by ordinary Node APIs.
"""

import json
from datetime import UTC, datetime
from ipaddress import ip_address
from typing import Any, Annotated

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import insert, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import node_agent_blazecore_profiles, node_agent_registrations
from app.node_blazecore_access import invalidate_blaze_billing, lock_running_blaze
from app.node_blazecore_contract import BLAZE_MAX_GENERATION
from app.operation.tls_presets import decrypt_private_key, encrypt_private_key

BLAZE_NATIVE_CAPABILITY = "blazecore.native-config.v1"
BLAZE_NATIVE_EXTENDED_CAPABILITY = "blazecore.native-config.v2"
MAX_NATIVE_BYTES = 90_000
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


def _native_name(value: Any, seen: set[str]) -> str:
    if (not isinstance(value, str) or not value or len(value) > 128
            or value.startswith("waylane-") or value in seen):
        raise ValueError("Invalid, duplicated or reserved native name")
    seen.add(value)
    return value


def _native_group(entry: NativeEntry) -> None:
    if set(entry) - NATIVE_GROUP_FIELDS:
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


def _native_listener(entry: NativeEntry, sockets: set[tuple[str, int]]) -> int | None:
    if set(entry) - NATIVE_LISTENER_FIELDS:
        raise ValueError("Unsupported native listener fields")
    protocol = entry.get("protocol")
    kind = protocol.get("type") if isinstance(protocol, dict) else None
    if kind not in NATIVE_PROTOCOLS:
        raise ValueError("Unsupported native listener protocol")
    transport = entry.get("transport", "udp" if kind == "wireguard" else "tcp")
    if transport not in {"tcp", "udp", "quic"}:
        raise ValueError("Unsupported native listener transport")
    if kind == "wireguard":
        if transport != "udp" or not isinstance(protocol.get("peers"), list) or not protocol["peers"]:
            raise ValueError("WireGuard requires UDP and configured peers")
    elif kind in {"hysteria2", "tuic"}:
        if transport != "quic" or not isinstance(entry.get("quic_settings"), dict) or not entry["quic_settings"]:
            raise ValueError("QUIC listener requires explicit QUIC settings")
        if kind == "hysteria2" and (not isinstance(protocol.get("password"), str) or not protocol["password"]):
            raise ValueError("Hysteria2 requires authentication")
        if kind == "tuic" and not all(isinstance(protocol.get(key), str) and protocol[key] for key in ("uuid", "password")):
            raise ValueError("TUIC requires UUID and password")
    elif transport == "udp" or (transport == "quic" and kind != "xhttp"):
        raise ValueError("Invalid listener transport for protocol")
    if kind == "tls" and not any(
        isinstance(protocol.get(field), dict) and protocol[field]
        for field in ("reality_targets", "tls_targets", "sni_targets", "default_target")
    ):
        raise ValueError("TLS requires explicit targets")
    if transport == "quic" and (not isinstance(entry.get("quic_settings"), dict) or not entry["quic_settings"]):
        raise ValueError("QUIC requires explicit settings")
    address = entry.get("address")
    if kind == "wireguard" and address is None and protocol.get("peer_client_chain") is not None:
        return None
    if not isinstance(address, str):
        raise ValueError("A literal listener address is required")
    try:
        host, port_str = address.rsplit(":", 1)
        if host.startswith("[") and host.endswith("]"):
            host = host[1:-1]
        elif ":" in host:
            raise ValueError
        ip = ip_address(host)
        port = int(port_str)
    except (ValueError, TypeError):
        raise ValueError("Invalid native listener address") from None
    socket = ("tcp" if transport == "tcp" else "udp", port)
    if port < 1024 or port > 65535 or socket in sockets:
        raise ValueError("Privileged or conflicting native listener port")
    sockets.add(socket)
    if kind == "xhttp" and not (ip.is_private or ip.is_loopback):
        raise ValueError("Managed XHTTP requires a private listener")
    if kind in {"mixed", "socks", "http"} and not ip.is_loopback:
        raise ValueError("Local proxy must use loopback")
    return port


def native_requires_extended_capability(entries: list[NativeEntry]) -> bool:
    """Keep legacy v1 Nodes on the exact listener/route subset they understand."""
    for entry in entries:
        if "pem" in entry or "client_group" in entry:
            return True
        if entry.get("transport") != "tcp" or entry.get("protocol", {}).get("type") not in {
            "xhttp", "socks", "mixed",
        }:
            return True
        if set(entry) - {"name", "address", "transport", "protocol", "rules", "dns", "sniff"}:
            return True
        for rule in entry.get("rules", []):
            if (not isinstance(rule, dict) or set(rule) - {
                "conditions", "action", "client_chain", "no_resolve",
            }):
                return True
            if "client_chain" in rule:
                chain = rule["client_chain"]
                if not isinstance(chain, dict) or not isinstance(chain.get("protocol"), dict):
                    return True
                if chain["protocol"].get("type") not in {"direct", "reality"}:
                    return True
    return False


def validate_native_entries(entries: list[NativeEntry], ports: dict[str, int]) -> list[str]:
    """Bound operator-owned config entries before the Node's native CLI preflight."""
    if not isinstance(entries, list) or len(entries) > 32:
        raise ValueError("Too many native configuration entries")
    try:
        raw = json.dumps(entries, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    except (ValueError, TypeError):
        raise ValueError("Invalid native JSON") from None
    if len(raw.encode("utf-8")) > MAX_NATIVE_BYTES:
        raise ValueError("Native configuration is too large")
    seen_names: set[str] = set()
    sockets = {("tcp", int(port)) for port in ports.values()}
    listeners: list[str] = []
    for entry in entries:
        if not isinstance(entry, dict):
            raise ValueError("Native entries must be objects")
        if "pem" in entry:
            if set(entry) != {"pem", "data"} or not isinstance(entry["data"], str) or not entry["data"]:
                raise ValueError("Only inline named PEM data is permitted")
            _native_name(entry["pem"], seen_names)
        elif "client_group" in entry:
            _native_name(entry["client_group"], seen_names)
            _native_group(entry)
        else:
            name = _native_name(entry.get("name"), seen_names)
            _native_listener(entry, sockets)
            listeners.append(name)
    return sorted(listeners)


class BlazeNativeEditorInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_generation: Annotated[int, Field(strict=True, ge=1, le=BLAZE_MAX_GENERATION)]
    expected_revision: Annotated[int, Field(strict=True, ge=0, le=BLAZE_MAX_GENERATION)]
    entries: list[NativeEntry] = Field(max_length=32)

    @model_validator(mode="after")
    def bounded_native_json(self):
        # The Node independently validates nested BlazeCore types/rules and
        # performs native binary preflight before CAS reload.
        validate_native_entries(self.entries, {})
        return self


def decode_native_entries(ciphertext: str | None) -> list[NativeEntry]:
    if ciphertext is None:
        return []
    try:
        data = json.loads(decrypt_private_key(ciphertext))
        if not isinstance(data, list):
            raise ValueError
        validate_native_entries(data, {})
        return data
    except (TypeError, ValueError, KeyError):
        raise ValueError("Protected native configuration is unavailable") from None


async def read_native_editor(db: AsyncSession, node_uuid: str) -> dict:
    row = (
        (await db.execute(select(node_agent_blazecore_profiles).where(
            node_agent_blazecore_profiles.c.node_uuid == node_uuid
        ))).mappings().one_or_none()
    )
    try:
        entries = decode_native_entries(row["encrypted_native_config"] if row else None)
    except ValueError:
        raise HTTPException(409, "Protected native configuration is unavailable") from None
    return {"revision": row["revision"] if row else 0, "entries": entries}


async def set_native_editor(db: AsyncSession, node_uuid: str, body: BlazeNativeEditorInput) -> dict:
    if await lock_running_blaze(db, node_uuid, body.expected_generation) is None:
        raise HTTPException(409, "Running managed BlazeCore required")
    capabilities = await db.scalar(select(node_agent_registrations.c.capabilities).where(
        node_agent_registrations.c.node_uuid == node_uuid
    ))
    if BLAZE_NATIVE_CAPABILITY not in (capabilities or []):
        raise HTTPException(409, "Node must support the native BlazeCore editor")
    if (native_requires_extended_capability(body.entries)
            and BLAZE_NATIVE_EXTENDED_CAPABILITY not in (capabilities or [])):
        raise HTTPException(409, "Node must be upgraded for extended native BlazeCore configurations")
    table = node_agent_blazecore_profiles
    old = (
        (await db.execute(select(table).where(table.c.node_uuid == node_uuid).with_for_update()))
        .mappings().one_or_none()
    )
    revision = old["revision"] if old else 0
    if revision != body.expected_revision or revision >= BLAZE_MAX_GENERATION:
        raise HTTPException(409, "Reload the current BlazeCore profile revision")
    try:
        names = validate_native_entries(body.entries, old["ports"] if old else {})
        protected = encrypt_private_key(json.dumps(
            body.entries, ensure_ascii=False, separators=(",", ":"), sort_keys=True, allow_nan=False
        )) if body.entries else None
    except ValueError:
        raise HTTPException(422, "Invalid or unavailable native BlazeCore configuration") from None
    summary = {"listener_count": len(names), "names": names,
               "ports": [int(entry["address"].rsplit(":", 1)[-1])
                         for entry in body.entries if "name" in entry and "address" in entry]} if names else None
    groups = sorted(entry["client_group"] for entry in body.entries if "client_group" in entry)
    if groups:
        summary = (summary or {"listener_count": 0, "names": [], "ports": []}) | {"groups": groups}
    fields = dict(revision=revision + 1, encrypted_native_config=protected,
                  native_summary=summary, status="pending", last_error=None,
                  epoch=None, native_generation=None, reported_at=None, updated_at=datetime.now(UTC))
    if old:
        await db.execute(update(table).where(table.c.node_uuid == node_uuid).values(**fields))
    else:
        await db.execute(insert(table).values(node_uuid=node_uuid, generation=body.expected_generation,
                                              host=None, ports={}, preset_id=None,
                                              certificate_revision=None, **fields))
    await invalidate_blaze_billing(db, node_uuid)
    await db.commit()
    return {"generation": body.expected_generation, "revision": revision + 1,
            "status": "pending", "native_summary": summary}
