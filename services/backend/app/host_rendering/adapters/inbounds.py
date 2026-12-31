"""Build the same tag map for the host selector, validation and feed rendering."""

from collections import defaultdict

from sqlalchemy import case, func, select

from app.blazecore_xhttp.adapters import decode_xhttp_publications, validate_xhttp_publications
from app.blazecore_xhttp.domain import client_options
from app.core_configs_catalog.adapters.document import modern_entries
from app.core_configs_catalog.adapters.inbound_options import host_sources
from app.core_configs_catalog.adapters.preset_bindings import compiled_saved_entries
from app.core_configs_catalog.adapters.xray_protection import restore_document
from app.core_configs_catalog.domain import editable_managed_xhttp
from app.core_configs_catalog.domain.reality import editable_reality_listener
from app.core_runtime.adapters.keypair import get_wireguard_public_key, get_x25519_public_key
from app.core_runtime.adapters.registry import core_manager
from app.core_runtime.adapters.xray import XRayConfig
from app.db.models import (
    CoreConfig,
    ProxyHost,
    blazecore_saved_configs as saved,
    node_agent_blazecore_profiles as profiles,
    node_agent_xray_desired as xray,
    node_xray_document_sources as links,
)

_INVALID = (ValueError, KeyError, TypeError, AttributeError, IndexError, OSError)


def _xhttp_listener(entry: dict, port: int, encryption: str | None) -> dict | None:
    protocol = entry["protocol"]
    if protocol["protocol"].get("decryption", "none") != "none" and not encryption:
        return None
    return {
        "protocol": "vless", "network": "xhttp", "port": port,
        "path": protocol["path"], "mode": protocol["mode"],
        "encryption": encryption or "none", **client_options(protocol),
    }


def _listener(entry, encryption=None):
    protocol = entry["protocol"]
    port = int(entry["address"].rsplit(":", 1)[1])
    if editable_managed_xhttp(entry):
        return _xhttp_listener(entry, port, encryption)
    if editable_reality_listener(entry):
        sni, target = next(iter(protocol["reality_targets"].items()))
        return {"protocol": "vless", "network": "tcp", "port": port, "tls": "reality",
                "sni": [sni], "pbk": get_x25519_public_key(target["private_key"]), "sids": target["short_ids"]}
    kind = protocol.get("type")
    if kind == "wireguard":
        try:
            return _wireguard_listener(protocol, port)
        except (KeyError, ValueError, TypeError):
            return None
    if kind in {"vless", "vmess", "trojan", "shadowsocks", "hysteria", "hysteria2"}:
        return {"protocol": kind, "network": entry.get("transport", "tcp"), "port": port}
    return None


def _wireguard_listener(protocol: dict, port: int) -> dict:
    return {
        "protocol": "wireguard", "network": "udp", "port": port, "listen_port": port,
        "public_key": get_wireguard_public_key(protocol["private_key"]),
        "address": protocol["addresses"], "mtu": protocol.get("mtu", 1408), "pre_shared_key": "",
        "engine": "amneziawg" if protocol.get("amnezia") else "wireguard",
        "amnezia": protocol.get("amnezia"),
    }


def _client_encryption(entries, ciphertext) -> dict[str, str]:
    try:
        publications = decode_xhttp_publications(ciphertext)
        validate_xhttp_publications(entries, publications)
    except ValueError:
        return {}
    return {item.name: item.client_encryption for item in publications if item.enabled}


def _listeners(entries, ciphertext=None):
    encryption = _client_encryption(entries, ciphertext)
    return {
        entry["name"]: data for entry in entries
        if "name" in entry and (data := _listener(entry, encryption.get(entry["name"])))
    }


async def _external_inbounds(db, sources):
    documents = {s.key: s.revision for s in sources if s.kind == "external"}
    numeric = {int(s.key) for s in sources if s.kind == "external-xray"}
    result = {}
    if documents:
        stmt = select(saved).where(saved.c.id.in_(documents), saved.c.archived_at.is_(None)).order_by(saved.c.id)
        for row in (await db.execute(stmt)).mappings():
            if row["revision"] != documents[row["id"]]:
                continue
            try:
                entries = await compiled_saved_entries(db, row, document_v1=True)
                result.update(_listeners(entries, row["encrypted_xhttp_publications"]))
            except _INVALID:
                continue
    if numeric:
        result.update(await core_manager.get_inbounds_by_tag(numeric))
    return result


def _native_rows(sources, *columns):
    nodes = {s.node for s in sources if s.kind == "native"}
    revision = func.coalesce(profiles.c.source_config_revision, profiles.c.revision)
    return select(profiles.c.node_uuid, profiles.c.source_config_id, revision, *columns).where(
        profiles.c.node_uuid.in_(nodes),
    ).order_by(revision, profiles.c.node_uuid)


async def _numeric_inbounds(db, sources):
    nodes = {s.node: (s.key, s.revision) for s in sources if s.kind == "xray"}
    if not nodes:
        return
    query = select(
        xray.c.node_uuid, xray.c.source_core_id, xray.c.generation, xray.c.config,
        CoreConfig.exclude_inbound_tags, CoreConfig.fallbacks_inbound_tags,
    ).join_from(xray, CoreConfig, CoreConfig.id == xray.c.source_core_id).where(
        xray.c.node_uuid.in_(nodes), CoreConfig.archived_at.is_(None),
    ).order_by(xray.c.generation, xray.c.node_uuid)
    for node, key, generation, config, excluded, fallbacks in await db.execute(query):
        if nodes[node] != (str(key), generation) or not config:
            continue
        try:
            parsed = XRayConfig(config, set(excluded or []), set(fallbacks or []))
            yield str(key), parsed.inbounds_by_tag
        except _INVALID:
            continue


async def _projected_inbounds(db, sources):
    allowed = defaultdict(set)
    for source in sources:
        if source.kind == "document" and source.tag:
            allowed[source.node, source.key, source.revision].add(source.tag)
    if not allowed:
        return
    query = select(xray.c.node_uuid, links.c.config_id, links.c.revision, xray.c.config).select_from(
        xray.join(links, links.c.node_uuid == xray.c.node_uuid),
    ).where(xray.c.node_uuid.in_({key[0] for key in allowed})).order_by(links.c.revision, xray.c.node_uuid)
    for node, key, revision, config in await db.execute(query):
        if not (tags := allowed.get((node, key, revision))) or not config:
            continue
        try:
            entries = XRayConfig(restore_document(node, config)).inbounds_by_tag
            yield {tag: data for tag, data in entries.items() if tag in tags}
        except _INVALID:
            continue


async def _assigned_inbounds(db, sources):
    result = {}
    native = {(s.node, s.key, s.revision) for s in sources if s.kind == "native"}
    if native:
        publications = case((profiles.c.xhttp_publications_revision == profiles.c.revision,
                             profiles.c.encrypted_xhttp_publications))
        query = _native_rows(sources, profiles.c.encrypted_native_config, publications)
        for node, key, revision, blob, ciphertext in await db.execute(query):
            if (node, key, revision) not in native:
                continue
            try:
                result.update(_listeners(modern_entries(blob), ciphertext))
            except _INVALID:
                continue
    async for entries in _projected_inbounds(db, sources):
        result.update(entries)
    async for _, entries in _numeric_inbounds(db, sources):
        result.update(entries)
    return result


async def _source_tags(db, sources):
    tags = defaultdict(set)
    external = {s.key for s in sources if s.kind == "external"}
    numeric = {int(s.key) for s in sources if s.kind == "external-xray"}
    for key, names in (await core_manager.inbound_tags_by_core(numeric)).items():
        tags[str(key)].update(names)
    for key, summary in await db.execute(select(saved.c.id, saved.c.native_summary).where(saved.c.id.in_(external))):
        tags[key].update((summary or {}).get("names", []))
    for _, key, _, summary in await db.execute(_native_rows(sources, profiles.c.native_summary)):
        tags[key].update((summary or {}).get("names", []))
    for source in sources:
        if source.kind == "document" and source.tag:
            tags[source.key].add(source.tag)
    async for key, entries in _numeric_inbounds(db, sources):
        tags[key].update(entries)
    return tags


async def configuration_host_counts(db) -> dict[str, int]:
    """Count each host once even when several nodes use the same listener."""
    tag = ProxyHost.inbound_tag
    stmt = select(tag, func.count()).where(tag.is_not(None)).group_by(tag)
    totals = dict((await db.execute(stmt)).all())
    if not totals:
        return {}
    tags = await _source_tags(db, await host_sources(db))
    return {key: sum(totals.get(tag, 0) for tag in names) for key, names in tags.items()}


async def host_inbounds(db, sources=None) -> dict[str, dict]:
    sources = await host_sources(db) if sources is None else sources
    result = await _external_inbounds(db, sources)
    if any(source.node for source in sources):
        result.update(await _assigned_inbounds(db, sources))
    return result
