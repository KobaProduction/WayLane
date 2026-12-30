"""Panel-owned public-key peers. No client private key is generated here."""

from uuid import UUID

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core_configs_catalog.adapters.wireguard_inventory import applied_site_listener, occupied_routes
from app.core_wireguard_deployment.domain import SiteConflict, site_network
from app.db.crud.wireguard import lock_device_pools
from app.db.models import (
    Subscription,
    SubscriptionHWID,
    wireguard_peer_imports as peers,
)


async def _binding(db, subject, hwid):
    return (await db.execute(select(peers).join(
        SubscriptionHWID, SubscriptionHWID.id == peers.c.device_id,
    ).where(SubscriptionHWID.subscription_uuid == subject, SubscriptionHWID.hwid == hwid))).one_or_none()


async def _check_routes(db, row, listener, routes):
    try:
        busy = await occupied_routes(db, row.node_uuid, listener, device_id=row.device_id)
        for peer in listener.protocol["peers"]:
            if peer["public_key"] != row.public_key:
                busy.extend(site_network(route) for route in peer["allowed_ips"])
        listener.validate(routes, busy)
    except ValueError as exc:
        raise SiteConflict(str(exc)) from exc


async def update_peer(db: AsyncSession, subject: UUID, hwid: str, values: dict) -> bool:
    row = await _binding(db, subject, hwid)
    if row is None:
        return False
    listener = await applied_site_listener(db, row.node_uuid, row.inbound_tag)
    await lock_device_pools(db, subject)
    generation = await db.scalar(select(Subscription.access_generation).where(Subscription.uuid == subject).with_for_update())
    if row.generation != generation:
        raise SiteConflict("Subscription access has been reissued")
    await _check_routes(db, row, listener, values["routes"])
    revision = values["revision"]
    result = await db.execute(update(peers).where(
        peers.c.device_id == row.device_id, peers.c.revision == revision,
    ).values({**values, "revision": revision + 1}))
    if result.rowcount != 1:
        raise SiteConflict("WireGuard device changed")
    return True
