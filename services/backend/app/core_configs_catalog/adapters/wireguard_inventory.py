"""Only applied native snapshots can supply subscription address ranges."""

from dataclasses import dataclass
from datetime import UTC, datetime
from functools import lru_cache
from ipaddress import ip_network

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.blazecore_control.domain.release import BLAZE_CAPABILITY, BLAZE_MANAGEMENT_CAPABILITY, valid_managed_config
from app.blazecore_grants.domain import BLAZE_ACCESS_CAPABILITY
from app.blazecore_native_gate.adapters.document import BLAZE_DOCUMENT_CAPABILITY
from app.blazecore_native_gate.domain.validation import MAX_PEER_ROUTES
from app.blazecore_profile.domain import BLAZE_PROFILE_CAPABILITY, BLAZE_SWAP_CAPABILITY
from app.core_configs_catalog.adapters.document import modern_entries
from app.core_wireguard_deployment.domain import (
    PEER_CAPABILITY,
    PEER_REPORT_TTL,
    PEER_USAGE,
    SiteConflict,
    SitePolicy,
    interface_networks,
    peer_host_offset,
    reserved_offsets,
    static_peer_routes,
)
from app.db.editor_history import snapshot
from app.db.models import (
    blazecore_saved_configs as saved,
    node_agent_blazecore_desired as desired,
    node_agent_blazecore_profiles as profiles,
    node_agent_registrations as registrations,
    wireguard_device_leases as leases,
    wireguard_peer_imports as imported,
)

PEER_CAPABILITIES = frozenset({
    BLAZE_CAPABILITY, BLAZE_MANAGEMENT_CAPABILITY, BLAZE_PROFILE_CAPABILITY,
    BLAZE_DOCUMENT_CAPABILITY, BLAZE_SWAP_CAPABILITY, BLAZE_ACCESS_CAPABILITY, PEER_CAPABILITY, PEER_USAGE,
})


def _servers(entries: list[dict]) -> list[dict]:
    # Server inventory follows the applied document, including IPv6 binds.
    return [entry for entry in entries if entry.get("protocol", {}).get("type") == "wireguard"
            and "peer_client_chain" not in entry["protocol"] and entry.get("address")]


# An immutable ciphertext identifies the exact revision. Retain only public routes,
# never the decrypted document or any key material from it.
@lru_cache(maxsize=128)
def native_interfaces(blob: str) -> tuple[dict, ...]:
    try:
        entries = modern_entries(blob)
        return tuple(_interface(entry) for entry in _servers(entries))
    except (TypeError, ValueError):
        return ()


def _interface(entry: dict) -> dict:
    protocol = entry["protocol"]
    return {
        "interface_name": entry["name"],
        "raw_ip": protocol.get("traffic") == "raw_ip",
        "address": protocol.get("addresses", []),
        "static": static_peer_routes(protocol["peers"], "allowed_ips"),
    }


def site_policy(interfaces: tuple[dict, ...], *, exclude_static: str | None = None) -> SitePolicy:
    pools = tuple(pool for entry in interfaces for pool in interface_networks(entry["address"]))
    static = tuple(ip_network(route) for entry in interfaces if entry["interface_name"] != exclude_static
                   for route in entry["static"])
    return SitePolicy(pools, static, MAX_PEER_ROUTES)


@dataclass(frozen=True, slots=True)
class SiteListener:
    protocol: dict
    policy: SitePolicy

    def validate(self, routes, busy=()) -> None:
        addresses = self.protocol.get("addresses", [])
        if not routes or not any(peer_host_offset(n, frozenset(reserved_offsets(addresses, n)), routes[0]) is not None
                                 for n in interface_networks(addresses)):
            raise SiteConflict("Address is outside the device pool")
        self.policy.validate(routes, raw_ip=self.protocol.get("traffic") == "raw_ip", busy=busy)


async def applied_site_listener(db: AsyncSession, node: str, inbound: str) -> SiteListener:
    c = profiles.c
    blob = await db.scalar(select(c.encrypted_native_config).where(
        c.node_uuid == node, c.status == "applied", c.applied_revision == c.revision,
    ).with_for_update())
    entries = modern_entries(blob) if blob else []
    servers = _servers(entries)
    matches = [entry["protocol"] for entry in servers if entry["name"] == inbound]
    if len(matches) != 1:
        raise SiteConflict("Expected one applied WireGuard listener")
    interfaces = tuple(_interface(entry) for entry in servers)
    return SiteListener(matches[0], site_policy(interfaces, exclude_static=inbound))


async def occupied_routes(db, node, listener: SiteListener, *, device_id=None, inbound=None):
    query = select(imported.c.routes).where(imported.c.node_uuid == node)
    if device_id is not None:
        query = query.where(imported.c.device_id != device_id)
    if inbound is not None:
        query = query.where(imported.c.inbound_tag != inbound)
    busy = [ip_network(route) for group in await db.scalars(query) for route in group]
    networks = [str(n) for n in listener.policy.pools]
    leased = select(leases.c.address).where(leases.c.network.in_(networks))
    busy.extend(ip_network(address) for address in await db.scalars(leased))
    return busy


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
