"""Transactional, operator-only import of a complete static WireGuard listener."""

from dataclasses import dataclass, replace
from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import insert, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core_configs_catalog.adapters.wireguard_inventory import SiteListener, applied_site_listener, occupied_routes
from app.core_wireguard_deployment.domain import site_endpoint
from app.db.models import (
    Admin,
    Group,
    ProxyInbound,
    Subscription,
    SubscriptionHWID,
    wireguard_peer_imports as imports,
)
from app.wireguard_import.domain import ImportedPeer, SnapshotMismatch, match_snapshot


@dataclass(frozen=True, slots=True)
class ImportTarget:
    admin_id: int
    node: UUID
    inbound: str
    snapshot_at: datetime
    history: bool
    note: str


def _values(target: ImportTarget, peer: ImportedPeer) -> dict:
    return {
        "node_uuid": str(target.node), "inbound_tag": target.inbound, "snapshot_at": target.snapshot_at,
        "public_key": peer.public_key, "routes": list(peer.routes), "mtu": peer.mtu, "keepalive": peer.keepalive,
        "peer_endpoint": peer.peer_endpoint, "peer_keepalive": peer.peer_keepalive,
        "dns": peer.dns, "client_routes": peer.client_routes, "remote_endpoint": peer.remote_endpoint,
        "upload": peer.upload if target.history else None, "download": peer.download if target.history else None,
    }


async def _existing(db: AsyncSession, target: ImportTarget, peers: list[ImportedPeer]) -> UUID | None:
    query = select(imports, Subscription.uuid, Subscription.admin_id, SubscriptionHWID.device_model).join_from(
        imports, SubscriptionHWID, imports.c.device_id == SubscriptionHWID.id,
    ).join(Subscription, SubscriptionHWID.subscription_uuid == Subscription.uuid).where(
        imports.c.node_uuid == str(target.node), imports.c.inbound_tag == target.inbound,
    ).with_for_update()
    rows = (await db.execute(query)).mappings().all()
    if not rows:
        return None
    expected = {p.public_key: dict(_values(target, p), device_model=p.name, admin_id=target.admin_id) for p in peers}
    if len(rows) != len(expected) or len({r.uuid for r in rows}) != 1:
        raise SnapshotMismatch("Incomplete or split import")
    for row in rows:
        values = expected.get(row.public_key)
        if not values or any(row[k] != v for k, v in values.items()):
            raise SnapshotMismatch("Conflicting WireGuard import")
    return rows[0].uuid


async def _wireguard_group(db: AsyncSession, target: ImportTarget) -> Group:
    inbound = await db.scalar(select(ProxyInbound).where(ProxyInbound.tag == target.inbound))
    if not inbound:
        raise SnapshotMismatch("The applied WireGuard inbound is missing from the catalog")
    return Group(name=f"WireGuard · {target.inbound}"[:64], inbounds=[inbound])


def validated_snapshot(rows: list[dict], listener: SiteListener, busy=()) -> list[ImportedPeer]:
    try:
        matched = match_snapshot(rows, listener.protocol["peers"])
        for peer in matched:
            listener.validate(peer.routes, busy)
        return [replace(peer, peer_endpoint=site_endpoint(peer.peer_endpoint)) for peer in matched]
    except ValueError as exc:
        raise SnapshotMismatch(str(exc)) from exc


async def _applied_snapshot(db, target, rows):
    node = str(target.node)
    try:
        listener = await applied_site_listener(db, node, target.inbound)
        busy = await occupied_routes(db, node, listener, inbound=target.inbound)
    except ValueError as exc:
        raise SnapshotMismatch(str(exc)) from exc
    return validated_snapshot(rows, listener, busy)


async def import_devices(db: AsyncSession, target: ImportTarget, rows: list[dict]) -> UUID:
    if target.snapshot_at.utcoffset() is None or not target.note.strip() or len(target.note) > 500:
        raise SnapshotMismatch("Expected dated snapshot and subscription note")
    peers = await _applied_snapshot(db, target, rows)
    if existing := await _existing(db, target, peers):
        return existing
    if not await db.get(Admin, target.admin_id):
        raise SnapshotMismatch("Unknown subscription owner")
    subject = Subscription(admin_id=target.admin_id, note=target.note, hwid_limit=len(peers))
    subject.groups = [await _wireguard_group(db, target)]
    db.add(subject)
    await db.flush()
    for peer in peers:
        device = SubscriptionHWID(subscription_uuid=subject.uuid, hwid=f"wg-{uuid4().hex}",
                                  device_model=peer.name, device_os="WireGuard")
        device.last_used_at = target.snapshot_at
        db.add(device)
        await db.flush()
        await db.execute(insert(imports).values(device_id=device.id, **_values(target, peer)))
    return subject.uuid
