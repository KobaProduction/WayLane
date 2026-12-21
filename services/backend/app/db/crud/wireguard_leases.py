"""Device address ownership. The caller locks pools, then subscriptions, then devices."""

from collections import defaultdict
from ipaddress import ip_interface
from secrets import token_bytes
from uuid import UUID

from sqlalchemy import case, delete, func, insert, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.inbound_admission import accessible_tags_stmt
from app.db.models import Subscription, SubscriptionHWID as Device, wireguard_device_leases as leases


def lease_query():
    return select(leases, Device.subscription_uuid).join(Device, Device.id == leases.c.device_id)


async def device_bindings(db: AsyncSession, uuid: UUID):
    query = lease_query().add_columns(Subscription.access_nonce).join(Subscription, Subscription.uuid == Device.subscription_uuid)
    return await db.execute(query.where(Device.subscription_uuid == uuid).order_by(leases.c.network))


async def owned_leases(db: AsyncSession, uuids: list[UUID], hwid: str | None = None):
    query = lease_query().where(Device.subscription_uuid.in_(uuids))
    if hwid is not None:
        query = query.where(Device.hwid == hwid)
    return (await db.execute(query.order_by(leases.c.network, Device.id))).all()


async def owned_networks(db: AsyncSession, uuids: list[UUID]) -> set[str]:
    query = select(leases.c.network).join(Device, Device.id == leases.c.device_id)
    networks = set()
    for start in range(0, len(uuids), 500):
        batch = uuids[start:start + 500]
        networks.update(await db.scalars(query.where(Device.subscription_uuid.in_(batch)).distinct()))
    return networks


async def peer_count(db: AsyncSession, scope: dict[str, str]) -> int:
    """Count device/listener pairs only once for a dual-stack listener."""
    if not scope:
        return 0
    tag = case(scope, value=leases.c.network).label("listener")
    allowed = accessible_tags_stmt(tags=set(scope.values())).subquery()
    pairs = (select(leases.c.device_id, tag)
             .join(Device, Device.id == leases.c.device_id)
             .join(allowed, (allowed.c.subscription_uuid == Device.subscription_uuid) & (allowed.c.tag == tag))
             .where(leases.c.network.in_(scope)).distinct())
    return int(await db.scalar(select(func.count()).select_from(pairs.subquery())) or 0)


async def remove_leases(db: AsyncSession, rows) -> dict[str, list[int]]:
    released = defaultdict(list)
    if not rows:
        return released
    for row in rows:
        if not row.reserved:
            interface = ip_interface(row.address)
            released[row.network].append(int(interface.ip) - int(ip_interface(row.network).ip))
    for start in range(0, len(rows), 500):
        addresses = [row.address for row in rows[start:start + 500]]
        await db.execute(delete(leases).where(leases.c.address.in_(addresses)))
    return released


async def claim(db: AsyncSession, device_id: int, rows, targets: dict, pools) -> tuple[bytes, list[str]]:
    owned = {row.network: row for row in rows if row.device_id == device_id}
    seed = next(iter(owned.values())).key_seed if owned else token_bytes(32)
    occupied = {row.address for row in rows}
    addresses = []
    for key, primary in sorted(targets.items()):
        if key in owned:
            if pools.accepts(key, owned[key].address):
                addresses.append(owned[key].address)
                continue
            # A newly reserved static route cannot go back on the free list.
            await remove_leases(db, [owned[key]])
        reserved = primary is not None and primary not in occupied
        address = primary if reserved else pools.take(key)
        await db.execute(insert(leases).values(
            device_id=device_id, network=key, address=address, key_seed=seed, reserved=reserved,
        ))
        addresses.append(address)
    return seed, addresses
