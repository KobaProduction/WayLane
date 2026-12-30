"""Transactional, operator-only import of a complete static WireGuard listener."""

from dataclasses import dataclass
from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import insert, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core_configs_catalog.adapters.document import modern_entries
from app.db.models import (
    Admin,
    Group,
    ProxyInbound,
    Subscription,
    SubscriptionHWID,
    node_agent_blazecore_profiles as profiles,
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


async def applied_peers(db: AsyncSession, target: ImportTarget) -> list[dict]:
    c = profiles.c
    snapshot = await db.scalar(select(c.encrypted_native_config).where(
        c.node_uuid == str(target.node), c.status == "applied", c.applied_revision == c.revision,
    ).with_for_update())
    if not snapshot:
        raise SnapshotMismatch("Expected an applied BlazeCore profile")
    matches = [e["protocol"] for e in modern_entries(snapshot) if e.get("name") == target.inbound]
    if len(matches) != 1 or matches[0].get("type") != "wireguard":
        raise SnapshotMismatch("Expected one WireGuard listener")
    return matches[0]["peers"]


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


async def import_devices(db: AsyncSession, target: ImportTarget, rows: list[dict]) -> UUID:
    if target.snapshot_at.utcoffset() is None or not target.note.strip() or len(target.note) > 500:
        raise SnapshotMismatch("Expected dated snapshot and subscription note")
    peers = match_snapshot(rows, await applied_peers(db, target))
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
