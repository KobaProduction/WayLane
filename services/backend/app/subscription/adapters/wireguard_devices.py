"""Panel-owned public-key peers. No client private key is generated here."""

from uuid import UUID

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core_configs_catalog.adapters.document import modern_entries
from app.core_wireguard_deployment.domain import interface_networks, peer_host_offset, reserved_offsets
from app.db.crud.wireguard import lock_device_pools
from app.db.models import (
    Subscription,
    SubscriptionHWID,
    node_agent_blazecore_profiles as profiles,
    wireguard_device_leases as leases,
    wireguard_peer_imports as peers,
)
from app.wireguard_import.domain import SnapshotMismatch, validate_routes


async def _binding(db, subject, hwid):
    return (await db.execute(select(peers).join(
        SubscriptionHWID, SubscriptionHWID.id == peers.c.device_id,
    ).where(SubscriptionHWID.subscription_uuid == subject, SubscriptionHWID.hwid == hwid))).one_or_none()


async def _protocol(db, row):
    c = profiles.c
    blob = await db.scalar(select(c.encrypted_native_config).where(
        c.node_uuid == row.node_uuid, c.status == "applied", c.applied_revision == c.revision,
    ).with_for_update())
    entries = modern_entries(blob) if blob else []
    matches = [e["protocol"] for e in entries if e.get("name") == row.inbound_tag]
    if len(matches) != 1 or matches[0].get("type") != "wireguard":
        raise SnapshotMismatch("Missing applied WireGuard listener")
    return matches[0]


async def _check_routes(db, row, protocol, routes):
    addresses = protocol["addresses"]
    pools = interface_networks(addresses)
    if not any(peer_host_offset(n, frozenset(reserved_offsets(addresses, n)), routes[0]) is not None for n in pools):
        raise SnapshotMismatch("Address is outside the device pool")
    others = await db.scalars(select(peers.c.routes).where(
        peers.c.node_uuid == row.node_uuid, peers.c.device_id != row.device_id,
    ))
    busy = [route for group in others for route in group]
    for peer in protocol["peers"]:
        if peer["public_key"] != row.public_key:
            busy.extend(peer["allowed_ips"])
    busy.extend(await db.scalars(select(leases.c.address).where(leases.c.network.in_([str(n) for n in pools]))))
    validate_routes(routes, busy, pools)


async def update_peer(db: AsyncSession, subject: UUID, hwid: str, values: dict) -> bool:
    row = await _binding(db, subject, hwid)
    if row is None:
        return False
    protocol = await _protocol(db, row)
    await lock_device_pools(db, subject)
    generation = await db.scalar(select(Subscription.access_generation).where(Subscription.uuid == subject).with_for_update())
    if row.generation != generation:
        raise SnapshotMismatch("Subscription access has been reissued")
    await _check_routes(db, row, protocol, values["routes"])
    revision = values["revision"]
    result = await db.execute(update(peers).where(
        peers.c.device_id == row.device_id, peers.c.revision == revision,
    ).values({**values, "revision": revision + 1}))
    if result.rowcount != 1:
        raise SnapshotMismatch("WireGuard device changed")
    return True
