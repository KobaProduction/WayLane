"""Operator-edited BlazeCore JSON; no Xray converter or source dependency.

The full native listener graph is encrypted at rest. The plaintext is returned
only by the explicit privileged editor endpoint and never by ordinary Node APIs.
"""

import json
from datetime import UTC, datetime
from ipaddress import ip_address
from typing import Annotated, Any

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import insert, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.blazecore_native_gate.application import NativeProfileEdit
from app.blazecore_native_gate.domain import Compiled, Conflict, Current, Edit, InvalidDocument, Replacement
from app.db.models import node_agent_blazecore_profiles, node_agent_registrations
from app.node_blazecore_access import invalidate_blaze_billing, lock_running_blaze
from app.node_blazecore_contract import BLAZE_MAX_GENERATION
from app.node_blazecore_xhttp_publication import (
    XHTTPPublication,
    decode_xhttp_publications,
    encode_xhttp_publications,
    validate_xhttp_publications,
)
from app.operation.tls_presets import decrypt_private_key, encrypt_private_key

BLAZE_NATIVE_CAPABILITY = "blazecore.native-config"
BLAZE_DOCUMENT_CAPABILITY = "blazecore.document.v1"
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


def _native_group(entry: NativeEntry, *, fields: frozenset[str] = NATIVE_GROUP_FIELDS) -> None:
    if "anti_dpi" in entry:
        direct = entry.get("client_chain")
        direct_only = direct == "direct" or (isinstance(direct, dict)
                                              and isinstance(direct.get("protocol"), dict)
                                              and direct["protocol"].get("type") == "direct")
        if (set(entry) != {"client_group", "client_chain", "anti_dpi"}
                or not direct_only or not _native_anti_dpi_binding(entry["anti_dpi"])):
            raise ValueError("Anti-DPI named Direct outbound requires a valid profile binding and one Direct hop")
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
    has_global = False
    for entry in entries:
        if not isinstance(entry, dict):
            raise ValueError("Native entries must be objects")
        if "global_settings" in entry:
            if has_global or set(entry) != {"global_settings"} or not isinstance(entry["global_settings"], dict):
                raise ValueError("Native configuration allows one global settings entry")
            has_global = True
            profiles = entry["global_settings"].get("anti_dpi_profiles", {})
            if (not isinstance(profiles, dict) or len(profiles) > 32
                    or any(not isinstance(name, str) or not 1 <= len(name) <= 63
                           or not isinstance(value, dict) or not isinstance(value.get("strategy"), str)
                           for name, value in profiles.items())):
                raise ValueError("Native Anti-DPI profile registry is invalid")
        elif "pem" in entry:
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
    # A binding may be scalar, a two-transport map, or nested TCP/UDP
    # protocol maps. Resolve only actual named profile references, never
    # protocol-map actions like pass/reject, through one domain-owned parser.
    from app.core_configs_catalog.anti_dpi import _profile_names, _referenced_names

    registry = _profile_names(entries)
    if _referenced_names(entries) - registry.keys():
        raise ValueError("Native Anti-DPI references an unknown profile")
    return sorted(listeners)


DOCUMENT_LISTENER_FIELDS = frozenset({
    "name", "address", "transport", "protocol", "rules", "routing", "dns", "sniff",
    "tcp_settings", "quic_settings",
})
DOCUMENT_GROUP_FIELDS = frozenset({
    "client_group", "type", "default", "client_chains", "client_chain",
    "url", "interval", "timeout", "tolerance", "lazy", "probe",
})


def _document_name(value: Any, seen: set[str]) -> str:
    if (not isinstance(value, str) or not value or len(value) > 128
            or value.startswith(("waylane-", "wl-inline-")) or value in seen):
        raise ValueError("Invalid, duplicated or reserved native name")
    seen.add(value)
    return value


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


def _document_listener(entry: NativeEntry, sockets: set[tuple[str, int]]) -> int | None:
    if set(entry) - DOCUMENT_LISTENER_FIELDS:
        raise ValueError("Unsupported native listener fields")
    protocol = entry.get("protocol")
    kind = protocol.get("type") if isinstance(protocol, dict) else None
    if kind not in NATIVE_PROTOCOLS:
        raise ValueError("Unsupported native listener protocol")
    inner = protocol.get("protocol")
    owned = inner if (kind == "xhttp" and isinstance(inner, dict) and inner.get("type") == "vless"
                      and protocol.get("mode") == "packet-up") else None
    _check_owned_fields(entry, managed_leaf=owned)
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


def validate_document_entries(entries: list[NativeEntry], ports: dict[str, int]) -> list[str]:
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
    has_global = False
    has_sections = False
    for entry in entries:
        if not isinstance(entry, dict):
            raise ValueError("Native entries must be objects")
        if "document_sections" in entry:
            sections = entry["document_sections"]
            if (has_sections or len(entry) != 1 or not isinstance(sections, dict)
                    or set(sections) - {"dns", "chains", "rule_sets", "probes", "routing"}
                    or any(not isinstance(value, dict) for value in sections.values())):
                raise ValueError("Invalid native sections")
            has_sections = True
        elif "global_settings" in entry:
            if has_global or set(entry) != {"global_settings"} or not isinstance(entry["global_settings"], dict):
                raise ValueError("Native configuration allows one global settings entry")
            has_global = True
            profiles = entry["global_settings"].get("anti_dpi_profiles", {})
            if (not isinstance(profiles, dict) or len(profiles) > 32
                    or any(not isinstance(name, str) or not 1 <= len(name) <= 63
                           or not isinstance(value, dict) or not isinstance(value.get("strategy"), str)
                           for name, value in profiles.items())):
                raise ValueError("Native Anti-DPI profile registry is invalid")
        elif "pem" in entry:
            if set(entry) != {"pem", "data"} or not isinstance(entry["data"], str) or not entry["data"]:
                raise ValueError("Only inline named PEM data is permitted")
            _document_name(entry["pem"], seen_names)
        elif "client_group" in entry:
            _document_name(entry["client_group"], seen_names)
            _native_group(entry, fields=DOCUMENT_GROUP_FIELDS)
        else:
            name = _document_name(entry.get("name"), seen_names)
            _document_listener(entry, sockets)
            listeners.append(name)
    # A binding may be scalar, a two-transport map, or nested TCP/UDP
    # protocol maps. Resolve only actual named profile references, never
    # protocol-map actions like pass/reject, through one domain-owned parser.
    from app.core_configs_catalog.anti_dpi import _profile_names, _referenced_names, is_managed_automatic_rule

    for entry in entries:
        for rule in entry.get("rules", []):
            if not isinstance(rule, dict):
                raise ValueError("Invalid native rule")
            if "anti_dpi_auto" in rule and not is_managed_automatic_rule(rule):
                raise ValueError("Invalid automatic profile binding")
            if "anti_dpi" in rule and (not isinstance(rule["anti_dpi"], str)
                    or rule.get("action") != "allow" or rule.get("client_chain", "direct") not in
                    ("direct", {"protocol": {"type": "direct"}}) or "client_chains" in rule):
                raise ValueError("Invalid direct profile binding")
    from app.core_configs_catalog.dns import validate_dns_references
    from app.core_configs_catalog.paths import validate_paths
    from app.core_configs_catalog.policies import validate_policies

    validate_dns_references(entries)
    validate_policies(entries)
    validate_paths(entries)
    registry = _profile_names(entries)
    if _referenced_names(entries) - registry.keys():
        raise ValueError("Native Anti-DPI references an unknown profile")
    return sorted(listeners)


class BlazeNativeEditorInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_generation: Annotated[int, Field(strict=True, ge=1, le=BLAZE_MAX_GENERATION)]
    expected_revision: Annotated[int, Field(strict=True, ge=0, le=BLAZE_MAX_GENERATION)]
    entries: list[NativeEntry] = Field(max_length=32)
    publications: list[XHTTPPublication] = Field(default_factory=list, max_length=16)

    @model_validator(mode="after")
    def bounded_native_json(self):
        # The Node independently validates nested BlazeCore types/rules and
        # performs native binary preflight before CAS reload.
        validate_native_entries(self.entries, {})
        validate_xhttp_publications(self.entries, self.publications)
        return self


class BlazeDocumentEditorInput(BlazeNativeEditorInput):
    """Internal, generation-pinned assignment depending on a verified document plan."""

    @model_validator(mode="after")
    def bounded_native_json(self):
        validate_document_entries(self.entries, {})
        validate_xhttp_publications(self.entries, self.publications)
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
        publications = decode_xhttp_publications(row["encrypted_xhttp_publications"] if row else None)
        validate_xhttp_publications(entries, publications)
    except ValueError:
        raise HTTPException(409, "Protected native configuration is unavailable") from None
    return {"revision": row["revision"] if row else 0, "entries": entries,
            "publications": [item.model_dump() for item in publications]}


class _NativeProfileStore:
    def __init__(self, db: AsyncSession):
        self.db = db
        self.old = None

    async def lock_running(self, node: str, generation: int):
        return await lock_running_blaze(self.db, node, generation) is not None

    async def capabilities(self, node: str):
        return await self.db.scalar(select(node_agent_registrations.c.capabilities).where(
            node_agent_registrations.c.node_uuid == node,
        ))

    async def lock_profile(self, node: str):
        table = node_agent_blazecore_profiles
        self.old = (await self.db.execute(select(table).where(table.c.node_uuid == node).with_for_update())
                    ).mappings().one_or_none()
        return Current(self.old["revision"], self.old["last_error"]) if self.old else None

    async def reject_queued(self, node: str, generation: int):
        from app.core_configs_catalog.apply_plan import reject_queued

        await reject_queued(self.db, node, generation)

    def has_document(self):
        from app.core_configs_catalog.document import is_document_source

        return bool(self.old and is_document_source(self.old.get("encrypted_native_config")))

    def compile(self, edit: Edit):
        ports = self.old["ports"] if self.old else {}
        if edit.checked:
            from app.core_configs_catalog.document import encode_source

            names = validate_document_entries(edit.entries, ports)
            return Compiled(names, encode_source(edit.entries))
        names = validate_native_entries(edit.entries, ports)
        protected = encrypt_private_key(json.dumps(
            edit.entries, ensure_ascii=False, separators=(",", ":"), sort_keys=True, allow_nan=False,
        )) if edit.entries else None
        return Compiled(names, protected)

    async def consume(self, edit: Edit, revision: int):
        from app.core_configs_catalog.apply_plan import consume

        return await consume(
            self.db, edit.node, edit.operation_id, self.old, edit.entries, edit.source_config,
            edit.source_revision, edit.generation, revision,
        )

    def compile_publications(self, edit: Edit):
        validate_xhttp_publications(edit.entries, edit.publications)
        return encode_xhttp_publications(edit.publications)

    async def save(self, edit: Edit, replacement: Replacement, *, exists: bool):
        table = node_agent_blazecore_profiles
        fields = {"source_config_id": edit.source_config, "source_config_revision": replacement.source_revision,
                  "revision": replacement.revision, "encrypted_native_config": replacement.native,
                  "encrypted_xhttp_publications": replacement.publications,
                  "xhttp_publications_revision": replacement.revision if replacement.publications else None,
                  "native_summary": replacement.summary, "status": "pending", "last_error": None,
                  "epoch": None, "native_generation": None, "reported_at": None, "updated_at": datetime.now(UTC)}
        if exists:
            await self.db.execute(update(table).where(table.c.node_uuid == edit.node).values(**fields))
        else:
            await self.db.execute(insert(table).values(node_uuid=edit.node, generation=edit.generation,
                                                      host=None, ports={}, preset_id=None,
                                                      certificate_revision=None, **fields))

    async def invalidate_billing(self, node: str):
        await invalidate_blaze_billing(self.db, node)

    async def commit(self):
        await self.db.commit()


async def set_native_editor(
    db: AsyncSession, node_uuid: str, body: BlazeNativeEditorInput, *,
    source_config_id: str | None = None, source_config_revision: int | None = None,
    operation_id: str | None = None,
) -> dict:
    service = NativeProfileEdit(
        _NativeProfileStore(db), BLAZE_MAX_GENERATION, BLAZE_DOCUMENT_CAPABILITY, BLAZE_NATIVE_CAPABILITY,
    )
    edit = Edit(node_uuid, body.expected_generation, body.expected_revision, body.entries, body.publications,
                source_config_id, source_config_revision, operation_id)
    try:
        return await service.run(edit)
    except Conflict as exc:
        raise HTTPException(409, str(exc)) from exc
    except InvalidDocument as exc:
        raise HTTPException(422, str(exc)) from None
