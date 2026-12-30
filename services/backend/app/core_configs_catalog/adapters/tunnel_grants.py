"""Resolve short-lived tunnel peers exclusively from the applied listener inventory."""

import logging
from dataclasses import dataclass
from datetime import datetime
from ipaddress import ip_network
from uuid import uuid5

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.blazecore_grants.domain import lease_expiry
from app.blazecore_native_gate.domain.validation import MAX_PEER_ROUTES
from app.core_configs_catalog.adapters.wireguard_inventory import native_interfaces, site_policy
from app.core_wireguard_deployment.adapters.device_keys import device_keys
from app.core_wireguard_deployment.domain import (
    MAX_PEERS,
    SitePolicy,
    WireGuardNetwork,
    conflicting_route_owners,
    interface_networks,
    peer_host_offset,
    reserved_offsets,
    site_endpoint,
)
from app.db.inbound_admission import admitted_subscription_pairs
from app.db.models import (
    Admin,
    AdminRole,
    ProxyInbound,
    Subscription,
    SubscriptionHWID,
    blazecore_saved_configs as saved,
    wireguard_device_leases as leases,
    wireguard_peer_imports as imported,
)
from app.db.tunnel_identity import tunnel_device_id
from app.hwid_policy.adapters import resolve_effective_hwid_settings
from app.settings import hwid_settings
from app.subscription.domain.device import device_limit, tunnel_device_limit

logger = logging.getLogger(__name__)


@dataclass(frozen=True, slots=True)
class _ListenerPool:
    network: WireGuardNetwork
    reserved: frozenset[int]
    routes: tuple[WireGuardNetwork, ...]
    raw_ip: bool
    policy: SitePolicy


def _inventory(blob: str) -> dict[tuple[str, str], _ListenerPool]:
    result = {}
    interfaces = native_interfaces(blob)
    policy = site_policy(interfaces)
    for entry in interfaces:
        if len(entry["address"]) > MAX_PEER_ROUTES:
            logger.error("WireGuard listener exceeds the route limit (%d)", MAX_PEER_ROUTES)
            continue
        routes = tuple(ip_network(value, strict=False) for value in entry["static"])
        for network in interface_networks(entry["address"]):
            reserved = frozenset(reserved_offsets(entry["address"], network))
            result[entry["interface_name"], str(network)] = _ListenerPool(network, reserved, routes, entry["raw_ip"], policy)
    return result


def _owned_devices():
    d, peer = SubscriptionHWID, imported.c
    rank = func.dense_rank().over(partition_by=d.subscription_uuid, order_by=d.id)
    return (
        select(d.id.label("device_id"), d.subscription_uuid, d.created_at.label("registered_at"), rank.label("slot"),
               leases.c.network, leases.c.key_seed, leases.c.address, peer.public_key, peer.routes, peer.peer_endpoint,
               peer.peer_keepalive, peer.node_uuid, peer.inbound_tag.label("bound_tag"), peer.enabled, peer.generation, peer.revision)
        .select_from(d).outerjoin(imported, peer.device_id == d.id).outerjoin(leases, leases.c.device_id == d.id)
        .where((peer.device_id.is_not(None)) | (leases.c.device_id.is_not(None)))
    ).subquery()


def _bindings(tags, now, node):
    owned = _owned_devices()
    pairs = admitted_subscription_pairs(now).where(ProxyInbound.tag.in_(tags)).distinct().subquery()
    external = (owned.c.node_uuid == node) & (owned.c.bound_tag == pairs.c.inbound_tag)
    external &= owned.c.enabled & (owned.c.generation == Subscription.access_generation)
    return (
        select(pairs.c.inbound_tag, owned, Subscription.access_nonce, Subscription._expire.label("deadline"),
               Subscription.hwid_limit, AdminRole.hwid.label("role_policy"))
        .select_from(pairs).join(Subscription, Subscription.uuid == pairs.c.subscription_uuid)
        .join(owned, owned.c.subscription_uuid == Subscription.uuid)
        .outerjoin(Admin, Admin.id == Subscription.admin_id).outerjoin(AdminRole, AdminRole.id == Admin.role_id)
        .where(owned.c.public_key.is_(None) | external)
        .order_by(owned.c.device_id, pairs.c.inbound_tag, owned.c.network)
    )


def _pool(row, zones):
    if not row.public_key:
        return zones.get((row.inbound_tag, row.network))
    if not row.routes:
        return None
    for (tag, _), zone in zones.items():
        if tag != row.inbound_tag or zone.routes or peer_host_offset(zone.network, zone.reserved, row.routes[0]) is None:
            continue
        try:
            zone.policy.validate(row.routes, raw_ip=zone.raw_ip)
            site_endpoint(row.peer_endpoint)
        except ValueError:
            logger.warning("Withholding incompatible WireGuard site grant for device %s", row.device_id)
            return None
        return zone
    return None


def _authorized(row, policy, zone: _ListenerPool | None) -> bool:
    if not zone or row.hwid_limit == 0:
        return False
    effective = resolve_effective_hwid_settings(policy, row.role_policy)
    limit = tunnel_device_limit(policy.wireguard_device_limit, device_limit(row.hwid_limit, effective))
    if not effective or not effective.enabled or row.slot > limit:
        return False
    return bool(row.public_key) or peer_host_offset(zone.network, zone.reserved, row.address, zone.routes) is not None


def _grant(row, expiry: int, config_id: str) -> dict:
    public = row.public_key or device_keys(row.key_seed, row.access_nonce)[1]
    grant = {"inbound": row.inbound_tag, "public_key": public, "allowed_ips": [], "expires_at": expiry}
    device = tunnel_device_id(row.subscription_uuid, row.device_id, row.registered_at)
    grant.update(subject_id=str(row.subscription_uuid), device_id=device.hex,
                 peer_id=uuid5(device, f"{config_id}:{row.inbound_tag}").hex)
    if row.public_key:
        grant["site"] = {"endpoint": row.peer_endpoint, "persistent_keepalive": row.peer_keepalive, "revision": row.revision}
    return grant


async def tunnel_grants(db: AsyncSession, profile, now: datetime) -> list[dict] | None:
    """None means no tunnel listener. An empty list authoritatively withdraws all dynamic peers."""
    zones = _inventory(profile["encrypted_native_config"])
    if not zones:
        return None
    active = select(saved.c.id).where(saved.c.id == profile["source_config_id"], saved.c.archived_at.is_(None))
    if not await db.scalar(active):
        return []
    policy = await hwid_settings()
    tags = {tag for tag, _ in zones}
    rows = await db.stream(_bindings(tags, now, profile.get("node_uuid")))
    try:
        return await _project_stream(rows, zones, policy, now, profile["source_config_id"])
    finally:
        await rows.close()


async def _project_stream(rows, zones, policy, now, config_id):
    grants = {}
    async for row in rows:
        expiry = lease_expiry(now, row.deadline)
        zone = _pool(row, zones)
        if expiry is None or not _authorized(row, policy, zone):
            continue
        key = row.inbound_tag, row.device_id
        if key not in grants:
            if len(grants) >= MAX_PEERS:
                # A profile merge can unite formerly independent budgets. Keep
                # established devices in stable order, never emit a mass revoke.
                logger.error("WireGuard peer capacity exceeded after profile change (%d)", MAX_PEERS)
                break
            grants[key] = _grant(row, expiry, config_id)
        grants[key]["allowed_ips"].extend(row.routes if row.public_key else [row.address])
    return _without_conflicts(grants.values())


def _without_conflicts(grants):
    sites = ((g["peer_id"], ip_network(route)) for g in grants if "site" in g for route in g["allowed_ips"])
    blocked = conflicting_route_owners(sites)
    if blocked:
        logger.warning("Withholding %d WireGuard sites with overlapping routes", len(blocked))
    return [g for g in grants if g["peer_id"] not in blocked]
