from __future__ import annotations

import json
from collections.abc import Iterable
from dataclasses import dataclass, replace
from ipaddress import IPv4Address, IPv4Network, IPv6Address, IPv6Network, ip_interface
from itertools import islice
from uuid import UUID

from sqlalchemy import and_, delete, insert, or_, select
from sqlalchemy.dialects.mysql import insert as mysql_insert
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core_configs_catalog.adapters.wireguard_inventory import deployed_interfaces
from app.core_runtime.adapters.keypair import generate_wireguard_keypair, get_wireguard_public_key
from app.core_runtime.domain.wireguard import xray_wireguard_allocatable_addresses
from app.core_wireguard_deployment.domain import (
    interface_networks,
    overlapping_pools,
    parse_peer_network,
    peer_host_offset,
    pick_peer_ip_for_inbound,
    project_pool_usage,
    reserved_offsets,
    static_peer_routes,
    usable_pool_capacity,
    usable_pool_offset,
)
from app.db.crud import wireguard_leases as leases
from app.db.crud.wireguard_device_pools import shared_pool_entries, unmanaged_offsets
from app.db.inbound_admission import accessible_tags_stmt
from app.db.models import (
    CoreConfig,
    CoreType,
    Subscription,
    WireGuardSubnet,
)
from app.observability.adapters.logging import get_logger
from app.subscription.adapters.config_cache import clear_sub_config_cache

logger = get_logger("wireguard-subnets")

FREE_IPS_LIMIT = 10000
# ponytail: free-list capped to bound JSON size; holes above the kept set stay
# reclaimable on reconcile (upgrade: sparse bitmap / run-length encoding).
FREE_OFFSETS_CAP = FREE_IPS_LIMIT
# Bound memory when reconcile loads / updates many users.
RECONCILE_USER_CHUNK = 5000

IpNetwork = IPv4Network | IPv6Network
IpAddress = IPv4Address | IPv6Address

# --- pure helpers -----------------------------------------------------------


def core_config_dict(core: CoreConfig) -> dict:
    cfg = core.config or {}
    if isinstance(cfg, str):
        cfg = json.loads(cfg)
    return cfg


def wg_core_interfaces(core: CoreConfig) -> list[dict]:
    """Allocation interfaces exclusively for managed Xray WireGuard inbounds.

    Xray outbounds and excluded inbounds never participate in user allocation.
    Only this view uses interface_name; the Xray config sent to nodes is unchanged.
    """
    if core.type not in (None, CoreType.xray):
        return []
    config = core_config_dict(core)
    excluded = set(core.exclude_inbound_tags or []) | set(core.fallbacks_inbound_tags or [])
    interfaces = []
    for inbound in config.get("inbounds", []):
        if inbound.get("protocol") == "wireguard" and inbound.get("tag") not in excluded:
            interface = _managed_xray_wg_interface(inbound)
            if interface is not None:
                interfaces.append(interface)
    return interfaces


def _managed_xray_wg_interface(inbound: dict) -> dict | None:
    settings = inbound.get("settings") or {}
    if not isinstance(settings, dict):
        return None
    try:
        addresses = xray_wireguard_allocatable_addresses(inbound.get("tag"), settings.get("address"))
        static = static_peer_routes(settings.get("peers", []), "allowedIPs")
    except (TypeError, ValueError):
        # The core parser rejects this inbound, so it is never served.
        return None
    if not addresses:
        return None
    return {
        "interface_name": inbound.get("tag"), "address": addresses,
        "server_addresses": [str(ip_interface(address)) for address in settings["address"]],
        "static": static,
    }


def wg_core_subnets(config: dict) -> list[IpNetwork]:
    """Unique client subnets of a WG core (IPv4 and/or IPv6), from interface addresses."""
    return interface_networks((config or {}).get("address"))


def render_peer_ip(subnet: IpNetwork, offset: int) -> str:
    host = type(subnet.network_address)(int(subnet.network_address) + offset)
    return f"{host}/{'32' if subnet.version == 4 else '128'}"


def peer_host(entry: str) -> tuple[int, int] | None:
    """(version, host_int) of a stored peer_ips entry; None if invalid."""
    network = parse_peer_network(entry)
    return (network.version, int(network.network_address)) if network is not None else None


def _host_address(version: int, host_int: int) -> IpAddress:
    return IPv4Address(host_int) if version == 4 else IPv6Address(host_int)


@dataclass(frozen=True)
class WgNamespace:
    """One allocation namespace: an exact client subnet shared by every WG core that uses it."""

    key: str  # canonical str(subnet), e.g. "10.0.0.0/24" or "fd00::/64"
    subnet: IpNetwork
    tags: frozenset[str]
    reserved: frozenset[int]  # network, last, and server interface offsets


@dataclass(frozen=True)
class RetiredWireGuard:
    """Historical address reservations, never a source of reachable inbound tags."""

    addresses: tuple[str, ...]

    def preserve_peers(self, entries, namespaces) -> list[str]:
        return [entry for entry in pick_peer_ip_for_inbound(self.addresses, entries)
                if (host := peer_host(entry)) is not None and match_namespace(namespaces, *host) is None]

    def keep_pool_keys(self) -> set[str]:
        return {str(network) for network in interface_networks(self.addresses)}

    def exclude_server_offsets(self, namespaces: dict[str, WgNamespace]) -> dict[str, WgNamespace]:
        return {key: replace(ns, reserved=ns.reserved | reserved_offsets(self.addresses, ns.subnet))
                for key, ns in namespaces.items()}


def wg_namespaces(cores: Iterable[CoreConfig]) -> dict[str, WgNamespace]:
    by_key = shared_pool_entries(cfg for core in cores for cfg in wg_core_interfaces(core))

    return _collapse_overlapping_namespaces({key: _create_namespace(key, rows) for key, rows in by_key.items()})


def _create_namespace(key: str, entries: list[tuple[dict, IpNetwork]]) -> WgNamespace:
    subnet = entries[0][1]
    reserved = {0, subnet.num_addresses - 1}
    tags: set[str] = set()
    for cfg, _ in entries:
        tag = str(cfg.get("interface_name") or "").strip()
        if tag:
            tags.add(tag)
        reserved.update(unmanaged_offsets(cfg, subnet))
        reserved.update(reserved_offsets(cfg.get("server_addresses") or cfg.get("address") or [], subnet))
    return WgNamespace(key, subnet, frozenset(tags), frozenset(reserved))


def _collapse_overlapping_namespaces(namespaces: dict[str, WgNamespace]) -> dict[str, WgNamespace]:
    """Keep the largest subnet when CIDRs overlap; merge its tags and reserved offsets."""
    if len(namespaces) < 2:
        return namespaces
    ordered = sorted(namespaces.values(), key=lambda ns: (ns.subnet.prefixlen, ns.key))
    kept: dict[str, WgNamespace] = {}
    for ns in ordered:
        keeper = next((other for other in kept.values()
                       if other.subnet.version == ns.subnet.version and other.subnet.overlaps(ns.subnet)), None)
        if keeper is None:
            kept[ns.key] = ns
        else:
            kept[keeper.key] = _merge_overlapping_namespaces(keeper, ns)
    return kept


def _merge_overlapping_namespaces(keeper: WgNamespace, ns: WgNamespace) -> WgNamespace:
    logger.warning("WireGuard subnet %s overlaps %s; skipping smaller/overlapping pool, merging into %s",
                   ns.key, keeper.key, keeper.key)
    base = int(keeper.subnet.network_address)
    reserved = set(keeper.reserved)
    for offset in ns.reserved:
        host = _host_address(ns.subnet.version, int(ns.subnet.network_address) + offset)
        if host in keeper.subnet:
            reserved.add(int(host) - base)
    return WgNamespace(keeper.key, keeper.subnet, keeper.tags | ns.tags, frozenset(reserved))


def wg_core_tags(cores: Iterable[CoreConfig]) -> set[str]:
    """Interface names (= inbound tags) of all WG cores, subnet or not."""
    tags: set[str] = set()
    for core in cores:
        for cfg in wg_core_interfaces(core):
            tag = str(cfg.get("interface_name") or "").strip()
            if tag:
                tags.add(tag)
    return tags


def offset_valid(ns: WgNamespace, offset: int) -> bool:
    return usable_pool_offset(ns.subnet, ns.reserved, offset)


def match_namespace(namespaces: dict[str, WgNamespace], version: int, host_int: int) -> WgNamespace | None:
    addr = _host_address(version, host_int)
    for ns in namespaces.values():
        if ns.subnet.version == version and addr in ns.subnet:
            return ns
    return None


def _usable_capacity(ns: WgNamespace) -> int:
    return usable_pool_capacity(ns.subnet, ns.reserved)


def _take_offset(ns: WgNamespace, row: WireGuardSubnet) -> int:
    """Pop the lowest valid free offset, or advance the high-water mark. Mutates the row."""
    free = list(row.free_offsets or [])
    valid = [offset for offset in free if offset_valid(ns, offset)]
    if valid:
        offset = min(valid)
        free.remove(offset)
        row.free_offsets = free
        return offset
    offset = row.next_offset
    while offset in ns.reserved:
        offset += 1
    if offset >= ns.subnet.num_addresses - 1:
        raise ValueError(f"WireGuard subnet {ns.subnet} has no free addresses")
    row.next_offset = offset + 1
    return offset


def _trim_free(offsets: list[int]) -> list[int]:
    if len(offsets) <= FREE_OFFSETS_CAP:
        return offsets
    return sorted(offsets)[:FREE_OFFSETS_CAP]


def _give_back(row: WireGuardSubnet, offsets: Iterable[int]) -> None:
    current = set(row.free_offsets or [])
    add = [offset for offset in offsets if offset > 0 and offset < row.next_offset and offset not in current]
    if add:
        row.free_offsets = _trim_free(list(row.free_offsets or []) + add)


async def tags_from_groups(groups: Iterable) -> set[str]:
    """Inbound tags of enabled groups (for freshly-created users whose association rows aren't queryable yet)."""
    tags: set[str] = set()
    for group in groups or []:
        if getattr(group, "is_disabled", False):
            continue
        inbounds = group.__dict__.get("inbounds")
        if inbounds is None:
            inbounds = await group.awaitable_attrs.inbounds
        tags.update(inbound.tag for inbound in inbounds)
    return tags


def _wireguard_candidate_public_key(settings: dict | None) -> str | None:
    wg = (settings or {}).get("wireguard") or {}
    private_key = wg.get("private_key")
    public_key = wg.get("public_key")
    if private_key:
        return public_key or get_wireguard_public_key(private_key)
    return public_key or None


def _ensure_wireguard_keys(
    db_user: Subscription,
    *,
    shared_keys: set[str] | frozenset[str] = frozenset(),
    occupied_keys: set[str] | None = None,
) -> bool:
    """Fill WG keys and repair keys known to collide with another peer.

    ``shared_keys`` contains public keys already held by another user in the
    current allocation operation or by an existing database user. Only the
    user currently being reconciled is rotated; existing outside users keep
    their stable key and will be considered when they are next reconciled.
    """
    proxy_settings = dict(db_user.proxy_settings or {})
    wg = dict(proxy_settings.get("wireguard") or {})
    private_key = wg.get("private_key")
    public_key = _wireguard_candidate_public_key(proxy_settings)
    if private_key and wg.get("public_key") and public_key not in shared_keys:
        return False

    if private_key and not wg.get("public_key") and public_key not in shared_keys:
        wg["public_key"] = public_key
    else:
        occupied = occupied_keys if occupied_keys is not None else set()
        while True:
            new_private, new_public = generate_wireguard_keypair()
            if new_public not in occupied:
                break
        wg["private_key"], wg["public_key"] = new_private, new_public
        occupied.add(new_public)
    proxy_settings["wireguard"] = wg
    db_user.proxy_settings = proxy_settings
    return True


def _user_peer_ips(db_user_settings: dict | None) -> list[str]:
    return list(((db_user_settings or {}).get("wireguard") or {}).get("peer_ips") or [])


def _set_user_peer_ips(db_user: Subscription, peer_ips: list[str]) -> None:
    proxy_settings = dict(db_user.proxy_settings or {})
    wg = dict(proxy_settings.get("wireguard") or {})
    wg["peer_ips"] = peer_ips
    proxy_settings["wireguard"] = wg
    db_user.proxy_settings = proxy_settings


def _peer_sort_key(entry: str) -> tuple[int, int]:
    host = peer_host(entry)
    return host if host is not None else (99, 0)


# --- queries ----------------------------------------------------------------


async def get_wg_cores(db: AsyncSession) -> list[CoreConfig]:
    """Xray Cores with managed WireGuard interfaces, not retired standalone engines."""
    active = or_(CoreConfig.type == CoreType.xray, CoreConfig.type.is_(None))
    result = await db.execute(select(CoreConfig).where(active, CoreConfig.archived_at.is_(None)))
    return [core for core in result.scalars().all() if wg_core_interfaces(core)]


def retired_wg_addresses(config: dict | str) -> list[str]:
    try:
        material = json.loads(config) if isinstance(config, str) else config
    except ValueError:
        return []
    addresses = material.get("address") if isinstance(material, dict) else None
    return [address for address in addresses if isinstance(address, str)] if isinstance(addresses, list) else []


async def _pool_layout(db: AsyncSession, inventory: list[dict] | None = None) -> tuple[dict[str, WgNamespace], RetiredWireGuard]:
    configurations = await db.scalars(select(CoreConfig.config).where(CoreConfig.type == CoreType.wg))
    retired = RetiredWireGuard(tuple(address for config in configurations for address in retired_wg_addresses(config)))
    namespaces = await device_namespaces(db, inventory)
    return retired.exclude_server_offsets(namespaces), retired


async def device_namespaces(db: AsyncSession, inventory: list[dict] | None = None) -> dict[str, WgNamespace]:
    cores = await get_wg_cores(db)
    interfaces = [cfg for core in cores for cfg in wg_core_interfaces(core)]
    interfaces.extend(inventory if inventory is not None else await deployed_interfaces(db))
    by_key = shared_pool_entries(interfaces)
    invalid = overlapping_pools(rows[0][1] for rows in by_key.values())
    result = {}
    for key, entries in by_key.items():
        if key in invalid:
            continue
        try:
            result[key] = _create_namespace(key, entries)
        except (ValueError, TypeError):
            logger.warning("Skipping unsafe WireGuard client range %s", key)
    return result


async def get_subscriptions_accessible_tags(db: AsyncSession, subscription_uuids: list[UUID]) -> dict[UUID, set[str]]:
    """Subscription UUID -> reachable inbound tags. One joined SELECT per 10k UUIDs."""
    if not subscription_uuids:
        return {}
    tags_by_subscription: dict[UUID, set[str]] = {}
    # asyncpg caps a statement at 32767 bind parameters, so a big group can't go into one IN (...).
    for start in range(0, len(subscription_uuids), 10_000):
        stmt = accessible_tags_stmt(subscription_uuids=subscription_uuids[start : start + 10_000])
        for subscription_uuid, tag in (await db.execute(stmt)).all():
            tags_by_subscription.setdefault(subscription_uuid, set()).add(tag)
    return tags_by_subscription


async def get_subscriptions_accessible_tags_by_inbound_tags(db: AsyncSession, tags: Iterable[str]) -> dict[UUID, set[str]]:
    """Like get_users_accessible_tags but for all users that can reach any of `tags` (no giant IN)."""
    tag_list = list(tags)
    if not tag_list:
        return {}
    tags_by_subscription: dict[UUID, set[str]] = {}
    for subscription_uuid, tag in (await db.execute(accessible_tags_stmt(tags=tag_list))).all():
        tags_by_subscription.setdefault(subscription_uuid, set()).add(tag)
    return tags_by_subscription


async def _stored_wireguard_keys_in_use(
    db: AsyncSession,
    public_keys: Iterable[str],
    excluded_subscription_uuids: Iterable[UUID],
) -> set[str]:
    """Find stored public keys held by subscriptions outside the current allocation batch."""
    keys = sorted({key for key in public_keys if key})
    excluded = set(excluded_subscription_uuids)
    if not keys:
        return set()

    public_key = Subscription.proxy_settings["wireguard"]["public_key"].as_string()
    found: set[str] = set()
    for start in range(0, len(keys), 500):
        stmt = select(Subscription.uuid, public_key).where(public_key.in_(keys[start : start + 500]))
        for subscription_uuid, stored_key in (await db.execute(stmt)).all():
            if subscription_uuid not in excluded and stored_key:
                found.add(stored_key)
    return found


def _peer_ips_present_clause():
    """Users with a non-empty wireguard.peer_ips array (dialect-portable JSON path)."""
    peer_ips = Subscription.proxy_settings["wireguard"]["peer_ips"]
    return and_(peer_ips.is_not(None), peer_ips.as_string() != "[]")


async def _subscription_uuids_with_peer_ips(db: AsyncSession) -> list[UUID]:
    """Return subscription UUIDs that have non-empty wireguard.peer_ips."""
    rows = (
        (await db.execute(select(Subscription.uuid).where(_peer_ips_present_clause()).order_by(Subscription.uuid)))
        .scalars()
        .all()
    )
    return list(rows)


async def _load_subscription_proxy_settings(db: AsyncSession, subscription_uuids: list[UUID]) -> list[tuple[UUID, dict | None]]:
    """Load (id, proxy_settings) for the given ids in stable chunks."""
    if not subscription_uuids:
        return []
    rows: list[tuple[UUID, dict | None]] = []
    by_id: dict[UUID, dict | None] = {}
    for i in range(0, len(subscription_uuids), RECONCILE_USER_CHUNK):
        chunk = subscription_uuids[i : i + RECONCILE_USER_CHUNK]
        for subscription_uuid, proxy_settings in (
            await db.execute(select(Subscription.uuid, Subscription.proxy_settings).where(Subscription.uuid.in_(chunk)))
        ).all():
            by_id[subscription_uuid] = proxy_settings
    for subscription_uuid in subscription_uuids:
        if subscription_uuid in by_id:
            rows.append((subscription_uuid, by_id[subscription_uuid]))
    return rows


async def ensure_wireguard_subnet_pools(db: AsyncSession, owner: UUID | None = None) -> None:
    """Upsert pool rows for current WG namespaces. O(subnets), not O(users).

    Used on core create so we do not run a full user reconcile; allocations happen when
    groups gain the inbound via sync_users_allocations.
    The rows stay locked until commit: a transaction that locks user rows before it allocates
    calls this first, to keep the pool -> users lock order of every other writer.
    """
    namespaces, _ = await _pool_layout(db)
    previous = await leases.owned_networks(db, [owner]) if owner else set()
    await _lock_subnet_rows(db, set(namespaces) | previous)
    await db.flush()


def _insert_pool_rows(dialect: str):
    if dialect == "postgresql":
        return pg_insert(WireGuardSubnet).on_conflict_do_nothing(index_elements=["network"])
    if dialect == "mysql":
        return mysql_insert(WireGuardSubnet).on_duplicate_key_update(network=WireGuardSubnet.network)
    return insert(WireGuardSubnet).prefix_with("OR IGNORE")


async def _lock_subnet_rows(db: AsyncSession, keys: Iterable[str]) -> dict[str, WireGuardSubnet]:
    """Get-or-create the pool rows and lock them for this transaction (sorted for deadlock safety)."""
    keys = sorted(set(keys))
    if not keys:
        return {}
    dialect = db.bind.dialect.name
    values = [{"network": key, "next_offset": 1, "free_offsets": []} for key in keys]
    await db.execute(_insert_pool_rows(dialect), values)

    stmt = (
        select(WireGuardSubnet)
        .where(WireGuardSubnet.network.in_(keys))
        .order_by(WireGuardSubnet.network)
        .execution_options(populate_existing=True)
    )
    if dialect != "sqlite":  # SQLite serializes writes; FOR UPDATE is a no-op there anyway
        stmt = stmt.with_for_update()
    rows = (await db.execute(stmt)).scalars().all()
    return {row.network: row for row in rows}


# --- sync (the single trigger) ----------------------------------------------


async def sync_users_allocations(
    db: AsyncSession,
    users: list[Subscription],
    *,
    tags_by_subscription: dict[UUID, set[str]] | None = None,
) -> list[Subscription]:
    """Reconcile each user's wireguard peer_ips and keys with their current group access.

    Allocates from the subnet pool rows for newly-accessible subnets, releases entries for
    subnets the user can no longer reach, and fills missing WG keys. All pool updates and
    user updates happen in the caller's transaction. Flushes; the caller commits.
    Returns the users that changed.
    """
    if not users:
        return []
    namespaces, retired = await _pool_layout(db)
    if tags_by_subscription is None:
        tags_by_subscription = await get_subscriptions_accessible_tags(db, [user.uuid for user in users])

    targets_by_user = {
        user.uuid: {ns.key for ns in namespaces.values() if ns.tags & tags_by_subscription.get(user.uuid, set())} for user in users
    }
    shared, occupied = await _wireguard_key_conflicts(db, users, targets_by_user)
    rows = await _lock_and_prune_leases(db, users, namespaces, targets_by_user)
    changed = [
        user for user in users
        if _sync_one_user(user, namespaces, rows, targets_by_user[user.uuid], shared, occupied, retired)
    ]
    if changed or rows:
        await db.flush()
    if changed:
        clear_sub_config_cache()
    return changed


async def _lock_and_prune_leases(db, users, namespaces, targets):
    touched = _touched_pool_keys(users, namespaces, targets)
    touched.update(await leases.owned_networks(db, list(targets)))
    rows = await _lock_subnet_rows(db, touched)
    await prune_device_leases(db, targets, rows)
    return rows


async def _wireguard_key_conflicts(db: AsyncSession, users, targets_by_user) -> tuple[set[str], set[str]]:
    candidate_keys = {
        candidate
        for user in users
        if targets_by_user[user.uuid] and (candidate := _wireguard_candidate_public_key(user.proxy_settings)) is not None
    }
    outside_keys = await _stored_wireguard_keys_in_use(db, candidate_keys, [user.uuid for user in users])
    by_candidate: dict[str, list[UUID]] = {}
    for user in users:
        if not targets_by_user[user.uuid]:
            continue
        candidate = _wireguard_candidate_public_key(user.proxy_settings)
        if candidate:
            by_candidate.setdefault(candidate, []).append(user.uuid)
    shared_keys = outside_keys | {key for key, ids in by_candidate.items() if len(ids) > 1}
    occupied_keys = candidate_keys | outside_keys

    return shared_keys, occupied_keys


def _touched_pool_keys(users, namespaces, targets_by_user) -> set[str]:
    touched: set[str] = set()
    for user in users:
        touched.update(targets_by_user[user.uuid])
        for entry in _user_peer_ips(user.proxy_settings):
            host = peer_host(entry)
            if host is not None and (ns := match_namespace(namespaces, *host)):
                touched.add(ns.key)
    return touched


def _old_user_offsets(old_ips, namespaces, rows, targets) -> dict[str, int]:
    kept: dict[str, int] = {}
    for entry in old_ips:
        host = peer_host(entry)
        if host is None:
            continue
        ns = match_namespace(namespaces, *host)
        if ns is None:
            continue  # Foreign/legacy entry: no matching pool to release.
        offset = host[1] - int(ns.subnet.network_address)
        if ns.key in targets and ns.key not in kept and offset_valid(ns, offset):
            kept[ns.key] = offset
        else:
            _give_back(rows[ns.key], [offset])
    return kept


def _sync_one_user(user, namespaces, rows, targets, shared_keys, occupied_keys, retired: RetiredWireGuard) -> bool:
    old_ips = _user_peer_ips(user.proxy_settings)
    kept = _old_user_offsets(old_ips, namespaces, rows, targets)
    for key in sorted(targets - set(kept)):
        kept[key] = _take_offset(namespaces[key], rows[key])
    new_ips = [render_peer_ip(namespaces[key].subnet, offset) for key, offset in kept.items()]
    new_ips.extend(retired.preserve_peers(old_ips, namespaces))
    new_ips.sort(key=_peer_sort_key)
    changed = new_ips != old_ips
    if changed:
        _set_user_peer_ips(user, new_ips)
    if targets and _ensure_wireguard_keys(user, shared_keys=shared_keys, occupied_keys=occupied_keys):
        changed = True
    return changed


async def sync_user_allocations(
    db: AsyncSession,
    db_user: Subscription,
    *,
    accessible_tags: set[str] | None = None,
) -> bool:
    tags_by_subscription = {db_user.uuid: accessible_tags} if accessible_tags is not None else None
    return bool(await sync_users_allocations(db, [db_user], tags_by_subscription=tags_by_subscription))


async def _release_proxy_settings(db: AsyncSession, settings_list: Iterable[dict | None]) -> None:
    namespaces, _ = await _pool_layout(db)
    releases: dict[str, list[int]] = {}
    for proxy_settings in settings_list:
        for entry in _user_peer_ips(proxy_settings):
            host = peer_host(entry)
            if host is not None and (ns := match_namespace(namespaces, *host)):
                releases.setdefault(ns.key, []).append(host[1] - int(ns.subnet.network_address))
    if not releases:
        return
    rows = await _lock_subnet_rows(db, releases)
    for key, offsets in releases.items():
        _give_back(rows[key], offsets)
    await db.flush()


async def release_users_allocations(db: AsyncSession, users: list[Subscription]) -> None:
    """Give the users' peer IPs back to the pool (called right before user deletion)."""
    if not users:
        return
    await release_device_leases(db, [user.uuid for user in users])
    await _release_proxy_settings(db, [user.proxy_settings for user in users])


async def release_allocations_by_subscription_uuids(db: AsyncSession, subscription_uuids: list[UUID]) -> None:
    """Release peer IPs for delete paths that carry subscription UUIDs."""
    if not subscription_uuids:
        return
    settings_list = (
        (await db.execute(select(Subscription.proxy_settings).where(Subscription.uuid.in_(subscription_uuids)))).scalars().all()
    )
    await release_device_leases(db, subscription_uuids)
    await _release_proxy_settings(db, settings_list)


class DevicePoolExhausted(Exception):
    """No usable address in one of the requested device pools."""


@dataclass
class DevicePools:
    namespaces: dict[str, WgNamespace]
    rows: dict[str, WireGuardSubnet]

    @classmethod
    async def lock(cls, db: AsyncSession, tags: set[str], inventory: list[dict] | None = None) -> DevicePools:
        if not tags:
            return cls({}, {})
        namespaces, _ = await _pool_layout(db, inventory)
        selected = {k: ns for k, ns in namespaces.items() if ns.tags & tags}
        return cls(selected, await _lock_subnet_rows(db, selected))

    def accepts(self, key: str, address: str) -> bool:
        ns = self.namespaces[key]
        return peer_host_offset(ns.subnet, ns.reserved, address) is not None

    def take(self, key: str) -> str:
        ns = self.namespaces[key]
        try:
            return render_peer_ip(ns.subnet, _take_offset(ns, self.rows[key]))
        except ValueError as exc:
            raise DevicePoolExhausted from exc

    def targets(self, settings: dict, tags: set[str]) -> dict[str, str | None]:
        primary = _user_peer_ips(settings)
        result = {}
        for key, ns in self.namespaces.items():
            if ns.tags & tags:
                addresses = pick_peer_ip_for_inbound([key], primary)
                result[key] = next((ip for ip in addresses if self.accepts(key, ip)), None)
        return result


async def _recycle_devices(db, retired, pools):
    for key, offsets in (await leases.remove_leases(db, retired)).items():
        if key in pools:
            _give_back(pools[key], offsets)
    await db.flush()


async def prune_device_leases(db, targets, pools):
    for start in range(0, len(targets), RECONCILE_USER_CHUNK):
        batch = list(targets)[start:start + RECONCILE_USER_CHUNK]
        rows = await leases.owned_leases(db, batch)
        revoked = [r for r in rows if r.network not in targets[r.subscription_uuid]]
        await _recycle_devices(db, revoked, pools)


async def lock_device_pools(db: AsyncSession, uuid: UUID) -> None:
    """Serialize a reset with first allocation, even before there is a lease to find."""
    tags = (await get_subscriptions_accessible_tags(db, [uuid])).get(uuid, set())
    previous = {row.network for row in await leases.owned_leases(db, [uuid])}
    if tags:
        namespaces, _ = await _pool_layout(db)
        previous.update(key for key, ns in namespaces.items() if ns.tags & tags)
    await _lock_subnet_rows(db, previous)


async def release_device_leases(db: AsyncSession, uuids: list[UUID], hwid: str | None = None) -> None:
    for start in range(0, len(uuids), RECONCILE_USER_CHUNK):
        batch = uuids[start:start + RECONCILE_USER_CHUNK]
        rows = await leases.owned_leases(db, batch, hwid)
        if rows:
            pools = await _lock_subnet_rows(db, {r.network for r in rows})
            await _recycle_devices(db, await leases.owned_leases(db, batch, hwid), pools)


def _keep_device(row, ns, used, desired, eligible) -> bool:
    if ns is None or not ns.tags.intersection(eligible.get(row.subscription_uuid, ())):
        return False
    offset = peer_host_offset(ns.subnet, ns.reserved, row.address)
    if offset is None:
        return False
    if row.reserved:
        return row.address in desired.get(row.subscription_uuid, ())
    if offset in used[ns.key]:
        return False
    used[ns.key].add(offset)
    return True


async def preserve_device_leases(db, namespaces, used, desired, eligible):
    rows = await db.execute(leases.lease_query())
    revoked = [r for r in rows if not _keep_device(r, namespaces.get(r.network), used, desired, eligible)]
    await leases.remove_leases(db, revoked)


# --- full rebuild (core lifecycle & repair) ---------------------------------


async def reconcile_wireguard_subnets(db: AsyncSession) -> list[UUID]:
    """Rebuild pool rows and fix user peer_ips from ground truth after a WG core change.

    Handles subnet resize/move, server-IP moves, interface renames, duplicate IPs and
    orphaned namespaces. Flushes; the caller commits. Returns changed subscription UUIDs.

    Only loads users with WG group access or existing peer_ips.
    """
    namespaces, retired = await _pool_layout(db)
    archive_keys = retired.keep_pool_keys()
    await _lock_rebuild_pools(db, namespaces, archive_keys)
    all_tags = {tag for ns in namespaces.values() for tag in ns.tags}
    eligible = await get_subscriptions_accessible_tags_by_inbound_tags(db, all_tags) if all_tags else {}
    peer_ip_ids = await _subscription_uuids_with_peer_ips(db)
    user_rows = await _load_subscription_proxy_settings(db, sorted(set(eligible) | set(peer_ip_ids)))
    used, desired, needed = _scan_rebuild_users(user_rows, namespaces, eligible, retired)
    await preserve_device_leases(db, namespaces, used, desired, eligible)
    granted = _grant_missing_offsets(needed, used, namespaces)
    changed_ids = _merge_rebuild_allocations(desired, granted, namespaces, user_rows)
    await _apply_rebuilt_users(db, changed_ids, desired)
    await _replace_rebuilt_pools(db, used, namespaces, archive_keys)
    await db.flush()
    return changed_ids


async def _lock_rebuild_pools(db: AsyncSession, namespaces, archive_keys: set[str]) -> None:
    # Live and orphan rows are locked up front so sync cannot race the in-memory pass.
    statement = select(WireGuardSubnet.network)
    known = set(namespaces) | archive_keys
    if known:
        statement = statement.where(WireGuardSubnet.network.not_in(known))
    orphan_keys = (await db.execute(statement)).scalars().all()
    await _lock_subnet_rows(db, list(namespaces) + list(orphan_keys))


def _rebuild_user_offsets(proxy_settings, targets, namespaces, used):
    kept: dict[str, int] = {}
    for entry in _user_peer_ips(proxy_settings):
        host = peer_host(entry)
        if host is None:
            continue
        ns = match_namespace(namespaces, *host)
        if ns is None or ns.key not in targets or ns.key in kept:
            continue
        offset = host[1] - int(ns.subnet.network_address)
        # First holder keeps a duplicated IP; later holders get a fresh allocation.
        if offset_valid(ns, offset) and offset not in used[ns.key]:
            kept[ns.key] = offset
            used[ns.key].add(offset)
    return kept


def _scan_rebuild_users(user_rows, namespaces, eligible, retired: RetiredWireGuard):
    used: dict[str, set[int]] = {key: set() for key in namespaces}
    desired: dict[UUID, list[str]] = {}
    needed: dict[str, list[UUID]] = {}
    for subscription, settings in user_rows:
        tags = eligible.get(subscription, set())
        targets = {ns.key for ns in namespaces.values() if ns.tags & tags}
        kept = _rebuild_user_offsets(settings, targets, namespaces, used)
        for key in sorted(targets - set(kept)):
            needed.setdefault(key, []).append(subscription)
        native = [render_peer_ip(namespaces[key].subnet, offset) for key, offset in kept.items()]
        desired[subscription] = native + retired.preserve_peers(_user_peer_ips(settings), namespaces)
    return used, desired, needed


def _grant_missing_offsets(needed, used, namespaces):
    granted: dict[UUID, dict[str, int]] = {}
    for key, subscriptions in needed.items():
        ns = namespaces[key]
        cursor = 1
        for subscription in subscriptions:
            while cursor in ns.reserved or cursor in used[key]:
                cursor += 1
            if cursor >= ns.subnet.num_addresses - 1:
                logger.warning(f"WireGuard subnet {ns.subnet} exhausted; user {subscription} left without an IP")
                continue
            used[key].add(cursor)
            granted.setdefault(subscription, {})[key] = cursor
            cursor += 1
    return granted


def _merge_rebuild_allocations(desired, granted, namespaces, user_rows) -> list[UUID]:
    settings_by_id = dict(user_rows)
    changed_ids: list[UUID] = []
    for subscription, ips in desired.items():
        for key, offset in sorted(granted.get(subscription, {}).items()):
            ips.append(render_peer_ip(namespaces[key].subnet, offset))
        ips.sort(key=_peer_sort_key)
        if ips != _user_peer_ips(settings_by_id[subscription]):
            changed_ids.append(subscription)
    return changed_ids


async def _apply_rebuilt_users(db: AsyncSession, changed_ids, desired) -> None:
    for i in range(0, len(changed_ids), RECONCILE_USER_CHUNK):
        chunk = changed_ids[i : i + RECONCILE_USER_CHUNK]
        users = (await db.execute(select(Subscription).where(Subscription.uuid.in_(chunk)))).scalars().all()
        for user in users:
            ips = desired[user.uuid]
            _set_user_peer_ips(user, ips)
            if ips:
                _ensure_wireguard_keys(user)


async def _replace_rebuilt_pools(db: AsyncSession, used, namespaces, archive_keys: set[str]) -> None:
    keep = set(used) | archive_keys
    if not keep:
        await db.execute(delete(WireGuardSubnet))
        return
    await db.execute(delete(WireGuardSubnet).where(WireGuardSubnet.network.not_in(keep)))
    rows = await _lock_subnet_rows(db, used)
    for key, offsets in used.items():
        ns, row = namespaces[key], rows[key]
        row.next_offset = max(offsets) + 1 if offsets else 1
        free = (offset for offset in range(1, row.next_offset) if offset not in offsets and offset_valid(ns, offset))
        row.free_offsets = list(islice(free, FREE_OFFSETS_CAP))


# --- visibility -------------------------------------------------------------


async def get_subnet_usage(db: AsyncSession, *, free_limit: int = FREE_IPS_LIMIT) -> list[dict]:
    """Per-subnet address usage: capacity, used/free counts, and the first free IPs."""
    namespaces, _ = await _pool_layout(db)
    pool_rows = (await db.execute(select(WireGuardSubnet))).scalars().all()
    rows_by_key = {row.network: row for row in pool_rows}

    return [_subnet_usage_view(namespaces[key], rows_by_key.get(key), free_limit) for key in sorted(namespaces)]


def _subnet_usage_view(ns: WgNamespace, row: WireGuardSubnet | None, free_limit: int) -> dict:
    view = project_pool_usage(
        ns.subnet, ns.reserved, row.next_offset if row else 1, (row.free_offsets or []) if row else [],
        free_limit=free_limit,
    )
    return {"subnet": ns.key, "interface_tags": sorted(ns.tags), "capacity": view.capacity,
            "used": view.used, "free": view.free, "free_ips": view.free_ips}
