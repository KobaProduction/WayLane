"""WGDashboard imports use synthetic peers and a disposable database."""

from base64 import b64encode
from dataclasses import replace
from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from cryptography.fernet import Fernet
from sqlalchemy import insert, select, update
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.blazecore_peer_usage.domain import PeerReceipt, confirmed_samples
from app.blazecore_usage.adapters import SqlUsageStore
from app.core_configs_catalog.adapters import tunnel_grants as tunnels, wireguard_inventory
from app.core_configs_catalog.adapters.document import encode_source
from app.core_configs_catalog.adapters.repository import create_empty_saved
from app.core_wireguard_deployment.domain import SiteConflict
from app.db.base import Base
from app.db.models import (
    Admin,
    AdminRole,
    ProxyInbound,
    Subscription,
    SubscriptionHWID,
    node_agent_blazecore_profiles as profiles,
    node_agent_registrations,
    wireguard_device_leases,
    wireguard_peer_imports as imported,
)
from app.models.settings import HWIDSettings
from app.models.subscription_models import WireGuardDeviceUpdate
from app.subscription.adapters.admin_devices import SqlAdminDevices
from app.subscription.adapters.wireguard_devices import update_peer
from app.wireguard_import import adapters as adapter
from app.wireguard_import.domain import SnapshotMismatch
from tests.database import isolated_engine

NOW = datetime(2026, 12, 7, tzinfo=UTC)


def example():
    keys = [b64encode(bytes([i]) * 32).decode() for i in (1, 2)]
    peers = [{"public_key": keys[0], "allowed_ips": ["10.0.0.2/32", "192.168.3.0/24"]},
             {"public_key": keys[1], "allowed_ips": ["10.0.0.3/32"]}]
    rows = [{"id": p["public_key"], "name": f"router {i}", "mtu": 1420, "keepalive": 21,
                 "DNS": "10.0.0.1", "endpoint_allowed_ip": "0.0.0.0/0", "remote_endpoint": "example.org",
                 "allowed_ip": ", ".join(reversed(p["allowed_ips"])), "total_receive": 5 / 2**30, "total_sent": 0,
                 "total_data": 5 / 2**30, "cumu_sent": 2, "cumu_receive": 1, "cumu_data": 3} for i, p in enumerate(peers)]
    return rows, peers


def listener(peers):
    addresses = ["10.0.0.1/24"]
    protocol = {"type": "wireguard", "addresses": addresses, "peers": peers, "traffic": "raw_ip"}
    policy = wireguard_inventory.site_policy(({"interface_name": "wg", "address": addresses, "static": []},))
    return wireguard_inventory.SiteListener(protocol, policy)


def test_reject_conflicts():
    rows, peers = example()
    for change in ({"id": rows[1]["id"]}, {"allowed_ip": "10.0.0.2/32"},
                   {"total_data": 99}, {"total_sent": float("inf")}, {"cumu_sent": -1}):
        with pytest.raises(SnapshotMismatch):
            adapter.validated_snapshot([rows[0] | change, rows[1]], listener(peers))
    peers[1]["allowed_ips"] = ["10.0.0.3/32", "192.168.3.0/25"]
    rows[1]["allowed_ip"] = ", ".join(peers[1]["allowed_ips"])
    with pytest.raises(SnapshotMismatch, match="Overlapping"):
        adapter.validated_snapshot(rows, listener(peers))
    peers[1]["allowed_ips"] = ["10.0.1.1/32"]
    rows[1]["allowed_ip"] = "10.0.1.1/32"
    with pytest.raises(SnapshotMismatch, match="outside the device pool"):
        adapter.validated_snapshot(rows, listener(peers))


@pytest.mark.parametrize("route", [
    "0.0.0.0/0", "10.0.0.0/24", "192.168.3.0/25", "192.168.1.1/24", "8.8.8.0/24", "172.16.0.0/8",
    "fd42::%zone/64",
])
def test_panel_rejects_site_route(route):
    rows, peers = example()
    peers[0]["allowed_ips"].append(route)
    rows[0]["allowed_ip"] += ", " + route
    with pytest.raises(SnapshotMismatch):
        adapter.validated_snapshot(rows, listener(peers))


@pytest.mark.parametrize("endpoint", ["127.0.0.1:42", "[::ffff:127.0.0.1]:42", "255.255.255.255:43", "192.0.2.1:0"])
def test_endpoint_policy_shared_by_import_and_edit(endpoint):
    rows, peers = example()
    peers[0]["endpoint"] = endpoint
    with pytest.raises(SnapshotMismatch):
        adapter.validated_snapshot(rows, listener(peers))
    with pytest.raises(ValueError):
        WireGuardDeviceUpdate.endpoint(endpoint)


def test_import_checks_neighbors_and_skips_own_static_routes():
    rows, peers = example()
    current = {"interface_name": "wg", "address": ["10.0.0.1/24"], "static": peers[0]["allowed_ips"]}
    other = {"interface_name": "other", "address": [], "static": ["192.168.3.0/25"]}
    server = listener(peers)
    policy = wireguard_inventory.site_policy((current, other), exclude_static="wg")
    with pytest.raises(SnapshotMismatch, match="overlap"):
        adapter.validated_snapshot(rows, replace(server, policy=policy))
    policy = wireguard_inventory.site_policy((current,), exclude_static="wg")
    assert len(adapter.validated_snapshot(rows, replace(server, policy=policy))) == 2


def test_site_without_pool_and_scoped_input():
    rows, peers = example()
    server = listener(peers)
    del server.protocol["addresses"]
    with pytest.raises(SnapshotMismatch, match="outside the device pool"):
        adapter.validated_snapshot(rows, server)
    with pytest.raises(SiteConflict, match="zone"):
        WireGuardDeviceUpdate.networks(["10.0.0.2/32", "fd42::%zone/64"])


def test_overlapping_delegations_do_not_drop_unrelated_devices():
    def grant(key, route):
        return {"peer_id": key, "site": {}, "allowed_ips": [route]}

    valid = grant("c", "192.168.4.0/24")
    first = grant("a", "192.168.3.0/24")
    second = grant("b", "192.168.3.0/25")
    assert tunnels._without_conflicts([first, valid, second]) == [valid]
    assert tunnels._without_conflicts([second, valid, first]) == [valid]


async def seed(db, node):
    role = AdminRole(name="owner", is_owner=True)
    db.add(role)
    await db.flush()
    admin = Admin(username="alice", hashed_password="unused", role_id=role.id)
    db.add_all([admin, ProxyInbound(tag="wg")])
    await db.execute(insert(node_agent_registrations).values(
        node_uuid=str(node), secret_hash="unused", display_name="Test", agent_version="test",
        status="approved", capabilities=[], created_at=NOW,
    ))
    await db.execute(insert(profiles).values(
        node_uuid=str(node), generation=1, revision=2, applied_revision=2, ports={}, status="applied",
        encrypted_native_config="fixture", updated_at=NOW,
    ))
    await db.flush()
    return admin.id


@pytest.mark.asyncio
@pytest.mark.parametrize("history", [False, True])
async def test_import_idempotent_archive_only(monkeypatch, history):
    rows, peers = example()
    node = uuid4()
    engine = isolated_engine()
    monkeypatch.setattr(wireguard_inventory, "modern_entries", lambda _: [
        {"name": "wg", "address": "0.0.0.0:51820", "protocol": listener(peers).protocol},
    ])
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    async with async_sessionmaker(engine)() as db:
        target = adapter.ImportTarget(await seed(db, node), node, "wg", NOW, history, "WireGuard")
        subject = await adapter.import_devices(db, target, rows)
        await db.commit()
        assert subject == await adapter.import_devices(db, target, rows[::-1])
        with pytest.raises(SnapshotMismatch):
            await adapter.import_devices(db, replace(target, history=not history), rows)
        await assert_devices(db, subject, history, peers)
    await engine.dispose()


async def assert_devices(db, subject, history, peers):
    sub = (await db.scalars(select(Subscription))).one()
    assert sub.uuid == subject and sub.used_traffic == 0 and sub.online_at is None
    assert not await db.scalar(select(wireguard_device_leases))
    assert len((await db.scalars(select(SubscriptionHWID))).all()) == 2
    devices = await SqlAdminDevices(db, None, subject, visible=None).listed(subject)
    by_name = {d.device_model: d for d in devices.hwids}
    first = by_name["router 0"]
    assert first.wireguard_addresses == peers[0]["allowed_ips"]
    assert first.wireguard_public_key == peers[0]["public_key"]
    assert first.tunnel_traffic is None
    snapshot = first.wireguard_snapshot
    assert (snapshot.mtu, snapshot.keepalive) == (1420, 21)
    assert (snapshot.dns, snapshot.client_routes, snapshot.remote_endpoint) == ("10.0.0.1", "0.0.0.0/0", "example.org")
    if history:
        assert snapshot.traffic.upload == str(2**30 + 5)
        assert snapshot.traffic.download == str(2**31)
    else:
        assert snapshot.traffic is None


async def assert_live_separate(db, subject, node, grants):
    epoch, sync = str(uuid4()), str(uuid4())
    await db.execute(update(profiles).values(epoch=epoch, native_generation="1"))
    receipt = PeerReceipt.issued(sync, 1, epoch, "1", "2", grants, None, int(NOW.timestamp()))
    observation = {"runtime_generation": "1", "peer_revision": "2"}
    for up in ("156", "156", "208"):
        report = SimpleNamespace(epoch=epoch, runtime_generation="1", peer_profile_revision="2", peer_sync_id=sync,
                                 peer_usage=[(grants[0]["peer_id"], "1", up, "104")])
        samples = confirmed_samples(receipt, 1, report)
        await SqlUsageStore(db, str(node), 1, epoch, observation=observation, peer_samples=samples).account_peers(NOW)
    assert await db.scalar(select(Subscription.used_traffic).where(Subscription.uuid == subject)) == 312
    devices = await SqlAdminDevices(db, None, subject, visible=None).listed(subject)
    by_name = {d.device_model: d for d in devices.hwids}
    device = by_name["router 0"]
    assert device.wireguard_snapshot.traffic.upload == str(2**30 + 5)
    assert (device.tunnel_traffic.upload, device.tunnel_traffic.download) == ("208", "104")
    assert by_name["router 1"].tunnel_traffic is None


async def provision(db, node, peers):
    admin = await seed(db, node)
    protocol = {"type": "wireguard", "addresses": ["10.0.0.1/24"], "peers": peers, "traffic": "raw_ip"}
    entries = [{"name": "wg", "address": "0.0.0.0:51820", "protocol": protocol}]
    blob = encode_source(entries)
    saved = await create_empty_saved(db, "WG", blob)
    await db.execute(update(profiles).values(encrypted_native_config=blob, source_config_id=saved["id"]))
    return adapter.ImportTarget(admin, node, "wg", NOW, True, "WireGuard"), entries


async def desired(db):
    profile = (await db.execute(select(profiles))).mappings().one()
    return await tunnels.tunnel_grants(db, profile, NOW)


@pytest.mark.asyncio
async def test_managed_devices_and_revocation(monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    monkeypatch.setattr(tunnels, "hwid_settings", AsyncMock(return_value=HWIDSettings()))
    rows, peers = example()
    engine = isolated_engine()
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    async with async_sessionmaker(engine, expire_on_commit=False)() as db:
        target, entries = await provision(db, uuid4(), peers)
        subject = await adapter.import_devices(db, target, rows)
        await db.commit()
        assert await desired(db) == []
        entries[0]["protocol"]["peers"] = []
        await verify_profile_change(db, entries, peers[1]["public_key"])
        await db.execute(update(profiles).values(encrypted_native_config=encode_source(entries)))
        grants = await desired(db)
        assert len(grants) == 2 and {g["subject_id"] for g in grants} == {str(subject)}
        assert grants[0]["public_key"] == peers[0]["public_key"] and grants[0]["allowed_ips"] == peers[0]["allowed_ips"]
        device = (await db.scalars(select(SubscriptionHWID).order_by(SubscriptionHWID.id))).first()
        await check_stored_scope(db, device.id, peers)
        await assert_live_separate(db, subject, target.node, grants)
        await verify_settings(db, subject, device, entries)
    await engine.dispose()


def conflicting_servers():
    static = {"public_key": b64encode(b"x" * 32).decode(), "allowed_ips": ["192.168.3.0/24"]}
    for bind, addresses, peers in (
        ("[::]:51821", ["192.168.3.1/24"], []),
        ("0.0.0.0:51821", ["10.9.0.1/24"], [static]),
        ("0.0.0.0:51821", [], [static]),
    ):
        yield {"name": "other", "address": bind,
               "protocol": {"type": "wireguard", "addresses": addresses, "peers": peers}}


async def check_stored_scope(db, device_id, peers):
    row = update(imported).where(imported.c.device_id == device_id)
    await db.execute(row.values(routes=["10.0.0.2/32", "fd42::%zone/64"]))
    assert [g["public_key"] for g in await desired(db)] == [peers[1]["public_key"]]
    await db.execute(row.values(routes=peers[0]["allowed_ips"]))


async def verify_profile_change(db, entries, unaffected_key):
    tcp = entries[0] | {"protocol": entries[0]["protocol"] | {"traffic": "tcp_udp"}}
    for changed in ([tcp], *([*entries, other] for other in conflicting_servers())):
        await db.execute(update(profiles).values(encrypted_native_config=encode_source(changed)))
        assert [grant["public_key"] for grant in await desired(db)] == [unaffected_key]


async def verify_settings(db, subject, device, entries):
    settings = WireGuardDeviceUpdate(
        revision=1, enabled=True, routes=["10.0.0.2/32", "10.10.3.0/24"], peer_endpoint="192.0.2.1:51822",
        peer_keepalive=21, remote_endpoint="wg.example.org", dns="10.0.0.1", client_routes="0.0.0.0/0", mtu=1420, keepalive=15,
    ).model_dump()
    with pytest.raises(SiteConflict):
        await update_peer(db, subject, device.hwid, settings | {"routes": ["10.0.0.3/32"]})
    for other in conflicting_servers():
        await db.execute(update(profiles).values(encrypted_native_config=encode_source([*entries, other])))
        with pytest.raises(SiteConflict, match="overlap"):
            await update_peer(db, subject, device.hwid, settings | {"routes": ["10.0.0.2/32", "192.168.3.0/24"]})
    await db.execute(update(profiles).values(encrypted_native_config=encode_source(entries)))
    assert await update_peer(db, subject, device.hwid, settings)
    assert (await desired(db))[0]["site"] == {"endpoint": "192.0.2.1:51822", "persistent_keepalive": 21, "revision": 2}
    with pytest.raises(SiteConflict):
        await update_peer(db, subject, device.hwid, settings)
    await update_peer(db, subject, device.hwid, settings | {"revision": 2, "enabled": False})
    assert len(await desired(db)) == 1
    await db.execute(update(Subscription).values(status="disabled"))
    assert not await desired(db)
    await db.execute(update(Subscription).values(status="active", access_generation=2))
    assert not await desired(db)
