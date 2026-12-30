"""Only applied native snapshots can supply subscription address ranges."""

from datetime import UTC, datetime
from functools import lru_cache

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.blazecore_control.domain.release import BLAZE_CAPABILITY, BLAZE_MANAGEMENT_CAPABILITY, valid_managed_config
from app.blazecore_grants.domain import BLAZE_ACCESS_CAPABILITY
from app.blazecore_native_gate.adapters.document import BLAZE_DOCUMENT_CAPABILITY
from app.blazecore_native_gate.domain.validation import MAX_PEER_ROUTES
from app.blazecore_profile.domain import BLAZE_PROFILE_CAPABILITY, BLAZE_SWAP_CAPABILITY
from app.core_configs_catalog.adapters.document import modern_entries
from app.core_configs_catalog.domain.wireguard import editable_wg_listener
from app.core_wireguard_deployment.domain import (
    PEER_CAPABILITY,
    PEER_REPORT_TTL,
    PEER_USAGE,
    interface_networks,
    static_peer_routes,
)
from app.db.editor_history import snapshot
from app.db.models import (
    blazecore_saved_configs as saved,
    node_agent_blazecore_desired as desired,
    node_agent_blazecore_profiles as profiles,
    node_agent_registrations as registrations,
    wireguard_peer_imports as imported,
)

PEER_CAPABILITIES = frozenset({
    BLAZE_CAPABILITY, BLAZE_MANAGEMENT_CAPABILITY, BLAZE_PROFILE_CAPABILITY,
    BLAZE_DOCUMENT_CAPABILITY, BLAZE_SWAP_CAPABILITY, BLAZE_ACCESS_CAPABILITY, PEER_CAPABILITY, PEER_USAGE,
})


# An immutable ciphertext identifies the exact revision. Retain only public routes,
# never the decrypted document or any key material from it.
@lru_cache(maxsize=128)
def native_interfaces(blob: str) -> tuple[dict, ...]:
    try:
        entries = modern_entries(blob)
        return tuple(_interface(entry) for entry in entries if editable_wg_listener(entry))
    except (TypeError, ValueError):
        return ()


def _interface(entry: dict) -> dict:
    protocol = entry["protocol"]
    return {
        "interface_name": entry["name"],
        "address": protocol.get("addresses", []),
        "static": static_peer_routes(protocol["peers"], "allowed_ips"),
    }


async def previous_interfaces(db, node: str, revision: int) -> tuple[dict, ...]:
    if not revision:
        return ()
    saved_profile = await snapshot(db, "node:" + node, revision)
    return native_interfaces(saved_profile["encrypted_native_config"]) if saved_profile else ()


def _inventory_query():
    rows = profiles.join(desired, (profiles.c.node_uuid == desired.c.node_uuid)
                         & (profiles.c.generation == desired.c.generation))
    rows = rows.join(saved, saved.c.id == profiles.c.source_config_id)
    rows = rows.join(registrations, registrations.c.node_uuid == profiles.c.node_uuid)
    return select(
        profiles.c.node_uuid, profiles.c.encrypted_native_config, profiles.c.ports,
        profiles.c.status, profiles.c.revision, profiles.c.applied_revision,
        profiles.c.epoch, profiles.c.native_generation, registrations.c.peer_observation, registrations.c.last_seen_at,
        registrations.c.capabilities, desired.c.runtime_status, desired.c.image, desired.c.config,
        desired.c.generation, desired.c.applied_generation,
    ).select_from(rows).where(
        saved.c.archived_at.is_(None), registrations.c.status == "approved", desired.c.action == "deploy",
    ).order_by(profiles.c.node_uuid)


async def _row_interfaces(db, row, reserve):
    current = native_interfaces(row.encrypted_native_config)
    if row.status == "applied" and row.applied_revision == row.revision:
        return current
    previous = await previous_interfaces(db, row.node_uuid, row.applied_revision)
    # A queued profile reserves its ranges but cannot grant access. Keep the
    # last confirmed pools while the replacement is unresolved.
    if reserve and row.status == "pending":
        return previous + current
    return previous


def _ready(row, now: float) -> bool:
    evidence = row.peer_observation or {}
    seen = row.last_seen_at
    if not seen or not evidence.get("session") or not row.epoch or not row.native_generation:
        return False
    heartbeat = seen if seen.tzinfo else seen.replace(tzinfo=UTC)
    return (
        row.status == "applied" and row.applied_revision == row.revision and not row.ports
        and row.runtime_status == "running" and row.applied_generation == row.generation
        and evidence.get("generation") == row.generation and evidence.get("epoch") == row.epoch
        and evidence.get("runtime_generation") == row.native_generation
        and now - min(heartbeat.timestamp(), evidence.get("at", 0)) <= PEER_REPORT_TTL
        and evidence.get("peer_traffic_ready") is True
        and PEER_CAPABILITIES.issubset(row.capabilities or ()) and valid_managed_config(row.image, row.config)
    )


async def _device_reservations(db: AsyncSession, nodes: set[str]) -> dict[tuple[str, str], list[str]]:
    reservations = {}
    if nodes:
        query = select(imported.c.node_uuid, imported.c.inbound_tag, imported.c.routes).where(imported.c.node_uuid.in_(nodes))
        for peer in await db.execute(query.order_by(imported.c.device_id)):
            reservations.setdefault((peer.node_uuid, peer.inbound_tag), []).extend(peer.routes)
    return reservations


async def deployed_interfaces(db: AsyncSession, *, reserve: bool = False) -> list[dict]:
    query = _inventory_query()
    if reserve and db.get_bind().dialect.name in {"mysql", "mariadb"}:
        query = query.with_for_update(read=True)
    interfaces = []
    # Pool reservation reads only interface ranges. Device allocation also needs occupied addresses.
    listeners = list(await db.execute(query))
    reservations = {} if reserve else await _device_reservations(db, {row.node_uuid for row in listeners})
    for row in listeners:
        ready = _ready(row, datetime.now(UTC).timestamp())
        for entry in await _row_interfaces(db, row, reserve):
            valid = len(entry["address"]) <= MAX_PEER_ROUTES
            routes = reservations.get((row.node_uuid, entry["interface_name"]), [])
            interfaces.append(dict(entry, node=row.node_uuid, ready=ready and valid, static=entry["static"] + routes))
    return interfaces


def peer_scopes(interfaces: list[dict], tags: set[str]) -> dict[str, dict[str, str]]:
    """One capacity budget per Core, shared by every listener on that Core."""
    blocked = {item["interface_name"] for item in interfaces if not item["ready"]}
    selected = tags - blocked
    nodes = {item["node"] for item in interfaces if item["interface_name"] in selected}
    scopes = {node: {} for node in nodes}
    for item in interfaces:
        if item["node"] in nodes:
            for network in interface_networks(item["address"]):
                scopes[item["node"]][str(network)] = item["interface_name"]
    return scopes
