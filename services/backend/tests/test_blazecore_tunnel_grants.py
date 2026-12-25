"""Disposable panel database and binary control envelopes for dynamic WG peers."""

import hashlib
from datetime import UTC, datetime, timedelta
from ipaddress import ip_address
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from cryptography.fernet import Fernet
from google.protobuf.json_format import MessageToDict
from sqlalchemy import insert, select, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.blazecore_control.domain.release import BLAZE_CORE_ID, BLAZE_STABLE_IMAGE
from app.core_configs_catalog.adapters import tunnel_grants as tunnels
from app.core_configs_catalog.adapters.document import encode_source
from app.core_configs_catalog.adapters.repository import create_empty_saved
from app.core_wireguard_deployment.adapters.device_keys import device_keys
from app.db.base import Base
from app.db.crud.device_tunnels import TunnelRequest
from app.db.crud.hwid import delete_subscription_hwid, register_subscription_hwid
from app.db.crud.wireguard import DevicePoolExhausted, reconcile_wireguard_subnets
from app.db.crud.wireguard_leases import owned_leases, peer_count
from app.db.models import (
    Group,
    ProxyInbound,
    Settings,
    Subscription,
    SubscriptionHWID,
    SubscriptionStatus,
    node_agent_blazecore_profiles as profiles,
    node_agent_registrations,
    subscriptions_groups_association,
    wireguard_device_leases as leases,
)
from app.models.blazecore_release import BlazeDesiredInput
from app.models.settings import HWIDSettings
from app.node_binary_transport import adapters as control
from app.routers.node_registry import set_desired_blazecore
from app.subscription.adapters.renderers.share import tunnel_targets
from tests.test_node_blazecore_access import CAPS, access_payload
from tests.test_saved_blazecore_wireguard_editor import sample


async def _running(sessions, node, secret):
    caps = [*CAPS, *control._DOCUMENT_CAPABILITIES, control.BLAZE_PROFILE_CAPABILITY, control.PEER_CAPABILITY]
    async with sessions() as db:
        await db.execute(insert(node_agent_registrations).values(
            node_uuid=str(node), secret_hash=hashlib.sha256(secret.encode()).hexdigest(),
            display_name="peer-qa", agent_version="0.1.0", status="approved", capabilities=caps,
            created_at=datetime.now(UTC)))
        await db.commit()
        await set_desired_blazecore(node, BlazeDesiredInput(
            action="deploy", expected_generation=0, image=BLAZE_STABLE_IMAGE), db=db, _=object())
    session = control.AgentBinarySession(str(node), secret)
    await session.receive(control.new_message("hello", str(node)))
    assert control.PEER_CAPABILITY in MessageToDict(session.outgoing.get_nowait().payload)["server_capabilities"]
    await session.receive(control.new_message("telemetry", str(node), payload={"node_version": "0.1.0", "capabilities": caps}))
    await session.push_desired()
    assert session.outgoing.get_nowait().kind == "desired"
    await session.receive(control.new_message("result", str(node), core_id=BLAZE_CORE_ID, generation=1, status="running"))
    assert session.outgoing.get_nowait().status == "accepted"
    return session


async def _bind_devices(db, node, epoch):
    entry = sample(awg=True)
    tag = entry["name"]
    blob = encode_source([entry])
    source = await create_empty_saved(db, "Peer test", blob)
    await db.execute(insert(profiles).values(
        node_uuid=str(node), generation=1, revision=2, applied_revision=2, ports={}, status="applied",
        source_config_id=source["id"], encrypted_native_config=blob, epoch=str(epoch), native_generation="1",
        updated_at=datetime.now(UTC)))
    group = Group(name="test", inbounds=[ProxyInbound(tag=tag)])
    owner = Subscription(entitlement="active", status=SubscriptionStatus.active, proxy_settings={})
    db.add_all([owner, group])
    await db.flush()
    await db.execute(insert(subscriptions_groups_association).values(subscription_uuid=owner.uuid, groups_id=group.id))
    for index in (3, 4):
        device = SubscriptionHWID(subscription_uuid=owner.uuid, hwid=f"device-{index}")
        db.add(device)
        await db.flush()
        await db.execute(insert(leases).values(device_id=device.id, network="10.77.0.0/24",
                         address=f"10.77.0.{index}/32", key_seed=bytes([index]) * 32, reserved=False))
    await db.commit()
    return owner


@pytest.mark.asyncio
async def test_last_listener_removed_only_after_receipt(tmp_path, monkeypatch):
    from app.blazecore_apply.adapters import BackendProfiles
    from app.db.models import blazecore_apply_plans as plans

    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path}/remove.db")
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    monkeypatch.setattr(control, "SessionLocal", sessions)
    node, epoch = uuid4(), uuid4()
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        session = await _running(sessions, node, f"wl_node_{node}_synthetic_only")
        async with sessions() as db:
            owner = await _bind_devices(db, node, epoch)
            profile = (await db.execute(select(profiles))).mappings().one()
            await BackendProfiles(db).remember_active(profile)
            await db.execute(insert(plans).values(
                node_uuid=str(node), operation_id=str(uuid4()), generation=1, config_id=profile["source_config_id"],
                config_revision=2, profile_revision=2, expires=0, status="queued",
                receipt={"epoch": str(epoch), "mode": "swap", "native_generation": "1"}))
            await db.execute(update(profiles).values(
                revision=3, status="pending", encrypted_native_config=encode_source([])))
            await db.commit()
            await reconcile_wireguard_subnets(db)
            assert len(await owned_leases(db, [owner.uuid])) == 2
            receipt = SimpleNamespace(status="applied", revision=3, epoch=epoch, native_generation="2", error_code=None)
            await session._persist_profile_receipt(db, 1, receipt)
            assert await owned_leases(db, [owner.uuid]) == []
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_native_ranges_and_receipts_serialize_across_nodes(postgres_engine, postgres_sessions, monkeypatch):
    import asyncio

    from sqlalchemy import text

    from app.core_wireguard_deployment.adapters import SqlWireGuardSubnetInventory, validate_native_ranges
    from app.core_wireguard_deployment.domain import WireGuardSubnetRejected
    from app.db.models import CoreConfig
    from tests.test_tls_preset_postgres import wait_for_lock

    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    monkeypatch.setattr(control, "SessionLocal", postgres_sessions)
    async with postgres_engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    node, other = uuid4(), uuid4()
    await _running(postgres_sessions, node, f"wl_node_{node}_synthetic_only")
    async with postgres_sessions() as db:
        db.add(CoreConfig(name="default", config={"inbounds": []}))
        owner = await _bind_devices(db, node, uuid4())
        owner_id = owner.uuid
        await db.execute(update(profiles).values(status="pending", applied_revision=0))
        await db.commit()
    candidate = sample(awg=True)
    candidate["protocol"]["addresses"] = ["10.77.0.1/16"]
    async with postgres_sessions() as first, postgres_sessions() as second, postgres_sessions() as observer:
        from app.blazecore_apply.domain import ApplyConflict
        from app.core_configs_catalog.adapters import apply_plan

        with pytest.raises(ApplyConflict, match="overlap"):
            await apply_plan.consume(first, str(other), str(uuid4()), None, [candidate], str(uuid4()), 1, 1, 0)
        await first.rollback()
        await SqlWireGuardSubnetInventory(first).lock()
        await first.execute(update(profiles).values(status="applied", applied_revision=2))
        pid = await first.scalar(text("SELECT pg_backend_pid()"))
        other_pid = await second.scalar(text("SELECT pg_backend_pid()"))
        task = asyncio.create_task(validate_native_ranges(second, str(other), [candidate]))
        try:
            await wait_for_lock(observer, other_pid, pid)
            await first.commit()
            with pytest.raises(WireGuardSubnetRejected, match="overlap"):
                await task
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        assert len(await owned_leases(second, [owner_id])) == 2
        await validate_native_ranges(second, str(node), [candidate])
        candidate["protocol"]["addresses"] = ["10.78.0.1/16"]
        await validate_native_ranges(second, str(other), [candidate])


async def _pending_tunnel(sessions, octet):
    from app.db.models import blazecore_apply_plans as plans

    node, epoch = uuid4(), uuid4()
    session = await _running(sessions, node, f"wl_node_{node}_synthetic_only")
    entry = sample(awg=True)
    entry["name"] = f"vpn-{octet}"
    entry["protocol"]["addresses"] = [f"10.{octet}.0.1/24"]
    entry["protocol"]["peers"][0]["allowed_ips"] = [f"10.{octet}.0.2/32"]
    blob = encode_source([entry])
    async with sessions() as db:
        source = await create_empty_saved(db, entry["name"], blob, commit=False)
        await db.execute(insert(profiles).values(
            node_uuid=str(node), generation=1, revision=1, applied_revision=0, ports={}, status="pending",
            source_config_id=source["id"], encrypted_native_config=blob, updated_at=datetime.now(UTC)))
        await db.execute(insert(plans).values(
            node_uuid=str(node), operation_id=str(uuid4()), generation=1, config_id=source["id"],
            config_revision=1, profile_revision=0, expires=0, status="queued",
            receipt={"epoch": str(epoch), "mode": "swap", "native_generation": "1"}))
        await db.commit()
    receipt = SimpleNamespace(status="applied", revision=1, epoch=epoch, native_generation="2", error_code=None)
    return session, receipt


@pytest.mark.asyncio
async def test_two_profile_receipts_preserve_both_pools(postgres_engine, postgres_sessions, monkeypatch):
    import asyncio

    from sqlalchemy import text

    from app.core_wireguard_deployment.adapters import SqlWireGuardSubnetInventory
    from app.db.models import CoreConfig, WireGuardSubnet
    from tests.test_tls_preset_postgres import wait_for_lock

    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    monkeypatch.setattr(control, "SessionLocal", postgres_sessions)
    async with postgres_engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    async with postgres_sessions() as seed:
        seed.add(CoreConfig(name="default", config={"inbounds": []}))
        await seed.commit()
    first, a = await _pending_tunnel(postgres_sessions, 77)
    second, b = await _pending_tunnel(postgres_sessions, 78)
    async with postgres_sessions() as db, postgres_sessions() as other, postgres_sessions() as observer:
        await SqlWireGuardSubnetInventory(db).lock()
        pid = await db.scalar(text("SELECT pg_backend_pid()"))
        other_pid = await other.scalar(text("SELECT pg_backend_pid()"))
        task = asyncio.create_task(second._persist_profile_receipt(other, 1, b))
        try:
            await wait_for_lock(observer, other_pid, pid)
            await first._persist_profile_receipt(db, 1, a)
            await asyncio.wait_for(task, timeout=5)
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        assert set(await observer.scalars(select(WireGuardSubnet.network))) == {"10.77.0.0/24", "10.78.0.0/24"}


@pytest.mark.asyncio
async def test_only_renderable_fallbacks_make_a_tunnel_optional():
    hosts = {
        1: SimpleNamespace(inbound_tag="wg", protocol="wireguard", wireguard_amnezia=None, network="udp", status=None, balancer_only=False),
        2: SimpleNamespace(inbound_tag="x", protocol="vless", network="xdrive", status=None, balancer_only=False),
    }
    user = SimpleNamespace(uuid=uuid4(), status="active", inbounds=["wg", "x"],
                           proxy_settings=SimpleNamespace(dict=lambda: {"vless": {"id": "test"}}))
    read = AsyncMock(return_value=hosts)
    empty = AsyncMock(return_value=[])
    assert await tunnel_targets(user, "links", read, empty) == ({"wg"}, False)
    assert await tunnel_targets(user, "xray", read, empty) == ({"wg"}, True)
    hosts[2].balancer_only = True
    assert await tunnel_targets(user, "xray", read, empty, empty) == ({"wg"}, False)
    hosts[1].balancer_only = True
    groups = AsyncMock(return_value=[SimpleNamespace(member_ids=(1, 2))])
    assert await tunnel_targets(user, "xray", read, empty, groups) == ({"wg"}, False)
    assert await tunnel_targets(user, "wireguard", read, empty, groups) == (set(), False)
    hosts[1].balancer_only = hosts[2].balancer_only = False
    endpoint = SimpleNamespace(network="tcp", protocol="vless")
    confirmed = AsyncMock(return_value=[(endpoint, {})])
    for transport in ("xhttp", "splithttp", "kcp"):
        hosts[2].network = transport
        assert await tunnel_targets(user, "sing_box", read, empty) == ({"wg"}, False)
        assert await tunnel_targets(user, "sing_box", read, confirmed) == ({"wg"}, True)
        assert await tunnel_targets(user, "sing_box", read, AsyncMock(return_value=[(hosts[2], {})])) == ({"wg"}, False)
    hosts[2].network = "tcp"
    assert await tunnel_targets(user, "sing_box", read, empty) == ({"wg"}, True)
    assert await tunnel_targets(user, "clash", read, confirmed) == ({"wg"}, False)
    assert await tunnel_targets(user, "clash_meta", read, empty) == ({"wg"}, True)
    hosts[2].network = "xdrive"
    assert await tunnel_targets(user, "links", read, confirmed) == ({"wg"}, True)
    assert await tunnel_targets(user, "wireguard", read, confirmed) == ({"wg"}, False)


async def _fill_sibling_listener(db):
    second = sample(awg=True)
    second.update(name="sibling", address="0.0.0.0:51822")
    second["protocol"]["addresses"] = ["10.78.0.1/16"]
    second["protocol"]["peers"][0]["allowed_ips"] = ["10.78.0.2/32"]
    blob = encode_source([sample(awg=True), second])
    await db.execute(update(profiles).values(encrypted_native_config=blob))
    filler = Subscription(proxy_settings={})
    group = Group(name="sibling-only", inbounds=[ProxyInbound(tag="sibling")])
    db.add_all([filler, group])
    await db.flush()
    await db.execute(insert(subscriptions_groups_association).values(subscription_uuid=filler.uuid, groups_id=group.id))
    now = datetime.now(UTC)
    await db.execute(insert(SubscriptionHWID.__table__), [
        {"subscription_uuid": filler.uuid, "hwid": f"existing-{i}", "created_at": now, "last_used_at": now}
        for i in range(4093)
    ])
    ids = await db.scalars(select(SubscriptionHWID.id).where(SubscriptionHWID.subscription_uuid == filler.uuid))
    start = ip_address("10.78.0.3")
    await db.execute(insert(leases), [
        {"device_id": device, "address": f"{start + index}/32", "network": "10.78.0.0/16",
         "reserved": False, "key_seed": bytes(32)} for index, device in enumerate(ids)
    ])
    await db.commit()


@pytest.mark.asyncio
async def test_admission_checks_runtime_capacity_and_revalidates_static_routes(tmp_path, monkeypatch):
    from app.db.crud.settings import write_blazecore_traffic_accounting
    from app.models.settings import TrafficAccountingSettings

    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path}/admission.db")
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    monkeypatch.setattr(control, "SessionLocal", sessions)
    node = uuid4()
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        session = await _running(sessions, node, f"wl_node_{node}_synthetic_only")
        epoch = uuid4()
        async with sessions() as db:
            owner = await _bind_devices(db, node, epoch)
            await session.receive(control.new_message("blazecore_access", str(node), core_id=BLAZE_CORE_ID,
                                                      generation=1, payload={**access_payload(epoch), "runtime_generation": "1"}))
            uuid, nonce = owner.uuid, owner.access_nonce
            await reconcile_wireguard_subnets(db)
            await db.commit()

            async def fetch(hwid, tags=None):
                request = TunnelRequest(tags or {"wg-native"}, nonce, False)
                request.limit = 4
                await register_subscription_hwid(db, uuid, hwid, tunnel=request)
                return request.result

            with pytest.raises(DevicePoolExhausted):
                await fetch("xray-only", {"foreign"})
            caps = await db.scalar(select(node_agent_registrations.c.capabilities))
            await db.execute(update(node_agent_registrations).values(capabilities=[]))
            await db.commit()
            with pytest.raises(DevicePoolExhausted):
                await fetch("legacy")
            await db.execute(update(node_agent_registrations).values(capabilities=caps))
            await db.commit()
            await _fill_sibling_listener(db)
            scope = {"10.77.0.0/24": "wg-native", "10.78.0.0/16": "sibling"}
            assert await peer_count(db, scope) == 4095
            assert await peer_count(db, {"10.78.0.0/16": "other-core"}) == 0
            assert await fetch("third")
            assert await peer_count(db, scope) == 4096
            with pytest.raises(DevicePoolExhausted):
                await fetch("fourth")
            assert await peer_count(db, scope) == 4096
            assert len(await owned_leases(db, [uuid])) == 3
            assert await db.scalar(select(SubscriptionHWID.id).where(SubscriptionHWID.hwid == "fourth")) is None

            entry = sample(awg=True)
            entry["protocol"]["peers"][0]["allowed_ips"] = ["10.77.0.3/32"]
            await db.execute(update(profiles).values(encrypted_native_config=encode_source([entry])))
            await db.commit()
            seed, addresses = await fetch("device-3")
            assert seed == bytes([3]) * 32 and "10.77.0.3/32" not in addresses
            assert len(await owned_leases(db, [uuid])) == 3
            db.add(Settings(webhook={}, notification_enable={}, subscription={}, hwid={}, general={}))
            await db.commit()
            assert await write_blazecore_traffic_accounting(db, TrafficAccountingSettings(enabled=True))
            await db.commit()
            with pytest.raises(DevicePoolExhausted):
                await fetch("device-3")
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_maximum_peer_snapshot_fits_transport_and_needs_one_ack():
    from app.blazecore_usage.adapters import BlazeAccessReport

    session = control.AgentBinarySession(str(uuid4()), "unused")
    report = BlazeAccessReport.model_validate(access_payload(uuid4()))
    grants = [
        {"inbound": "a" * 128, "public_key": device_keys(i.to_bytes(32, "big"), bytes(32))[1],
         "allowed_ips": [f"fd54:ab12:34cd:{prefix:x}::{i:x}/128" for prefix in range(0x1100, 0x1110)],
         "expires_at": int(datetime.now(UTC).timestamp()) + 90}
        for i in range(2, 4098)
    ]
    await session._send_tunnel_peers(1, report, "2", grants)
    assert session.outgoing.qsize() == 8
    for part in range(1, 9):
        frame = session.outgoing.get_nowait().SerializeToString()
        assert len(frame) < control.MAX_BINARY_FRAME
        payload = MessageToDict(control.decode_frame(frame).payload, preserving_proto_field_name=True)
        assert payload["part"] == part and payload["parts"] == 8
        assert payload["sync_id"] == session._peer_attempt.sync_id
        assert payload["peers"] == grants[512 * (part - 1):512 * part]


@pytest.mark.asyncio
async def test_peer_presence_requires_fresh_report_and_verified_restart(tmp_path, monkeypatch):
    from app.core_configs_catalog.adapters.wireguard_inventory import deployed_interfaces

    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path}/presence.db")
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    monkeypatch.setattr(control, "SessionLocal", sessions)
    monkeypatch.setattr(tunnels, "hwid_settings", AsyncMock(return_value=HWIDSettings()))
    node, old, fresh = uuid4(), uuid4(), uuid4()
    secret = f"wl_node_{node}_synthetic_only"

    async def report(session, epoch, **extra):
        data = {**access_payload(epoch), "runtime_generation": "1", **extra}
        await session.receive(control.new_message("blazecore_access", str(node), core_id=BLAZE_CORE_ID,
                                                  generation=1, payload=data))

    async def available():
        async with sessions() as reader:
            return (await deployed_interfaces(reader))[0]["ready"]

    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        session = await _running(sessions, node, secret)
        async with sessions() as db:
            owner = await _bind_devices(db, node, old)
            await reconcile_wireguard_subnets(db)
            await db.commit()
            assert not await available()
            await report(session, old)
            assert await available()
            obs = await db.scalar(select(node_agent_registrations.c.peer_observation))
            await db.execute(update(node_agent_registrations).values(peer_observation={**obs, "at": obs["at"] - 36}))
            await db.commit()
            assert not await available()
            request = TunnelRequest({"wg-native"}, owner.access_nonce, False)
            request.limit = 4
            sid = owner.uuid
            with pytest.raises(DevicePoolExhausted):
                await register_subscription_hwid(db, sid, "stale", tunnel=request)
            assert not await db.scalar(select(SubscriptionHWID.id).where(SubscriptionHWID.hwid == "stale"))
            assert len(await owned_leases(db, [sid])) == 2
            await db.rollback()
            await report(session, fresh, peer_document_revision="3")
            assert not await available()
            await report(session, fresh, peer_document_revision="2")
            assert await available()
            await report(session, old, peer_document_revision="2")
            await session.push_desired()
            msg = session.outgoing.get_nowait()
            assert msg.operation == "peers"
            data = MessageToDict(msg.payload, preserving_proto_field_name=True)
            assert data["epoch"] == str(fresh) and len(data["peers"]) == 2
            replacement = control.AgentBinarySession(str(node), secret)
            await replacement.receive(control.new_message("hello", str(node)))
            assert not await available()
            caps = list(session._session_capabilities)
            await replacement.receive(control.new_message("telemetry", str(node), payload={
                "node_version": "0.1.0", "capabilities": caps,
            }))
            await replacement.push_desired()
            await report(replacement, fresh)
            assert await available()
            await session.close()
            assert await available()
            await replacement.close()
            assert not await available()
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_device_removal_and_admission_replace_the_confirmed_peer_set(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path}/peers.db")
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    monkeypatch.setattr(control, "SessionLocal", sessions)
    policy = HWIDSettings()
    monkeypatch.setattr(tunnels, "hwid_settings", AsyncMock(return_value=policy))
    node, epoch = uuid4(), uuid4()
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        session = await _running(sessions, node, f"wl_node_{node}_synthetic_only")

        async def report(generation, sync_id=None):
            data = {**access_payload(epoch), "runtime_generation": str(generation)}
            if sync_id:
                data.update(peer_sync_id=sync_id, peer_profile_revision="2")
            await session.receive(control.new_message("blazecore_access", str(node), core_id=BLAZE_CORE_ID,
                                                      generation=1, payload=data))

        async def delivery():
            await session.push_desired()
            msg = session.outgoing.get_nowait()
            assert msg.kind == "blazecore_sync" and msg.operation == "peers"
            return MessageToDict(msg.payload, preserving_proto_field_name=True)

        async with sessions() as db:
            owner = await _bind_devices(db, node, epoch)
            await report(1)
            first = await delivery()
            assert [p["allowed_ips"] for p in first["peers"]] == [["10.77.0.3/32"], ["10.77.0.4/32"]]
            assert all(set(p) == {"inbound", "allowed_ips", "public_key", "expires_at"} for p in first["peers"])
            assert first["peers"][0]["public_key"] == device_keys(bytes([3]) * 32, owner.access_nonce)[1]
            await report(2, first["sync_id"])
            await session.push_desired()
            assert session.outgoing.empty()
            assert await db.scalar(select(profiles.c.native_generation)) == "2"
            await delete_subscription_hwid(db, owner.uuid, "device-3")
            next_sync = await delivery()
            assert next_sync["runtime_generation"] == "2"
            assert [p["public_key"] for p in next_sync["peers"]] == [first["peers"][1]["public_key"]]
            await report(3, next_sync["sync_id"])
            await db.execute(update(Subscription).values(entitlement="suspended"))
            await db.commit()
            assert (await delivery())["peers"] == []
            assert len(await owned_leases(db, [owner.uuid])) == 1
            await db.execute(update(Subscription).values(entitlement="active"))
            await db.commit()
            profile = (await db.execute(select(profiles))).mappings().one()
            fresh = await tunnels.tunnel_grants(db, profile, datetime.now(UTC))
            assert fresh[0]["public_key"] == first["peers"][1]["public_key"]
            await db.execute(update(Subscription).values(access_nonce=bytes([7]) * len(owner.access_nonce)))
            rotated = await tunnels.tunnel_grants(db, profile, datetime.now(UTC))
            assert rotated[0]["public_key"] != fresh[0]["public_key"]
            assert rotated[0]["allowed_ips"] == fresh[0]["allowed_ips"]
            now = datetime.now(UTC).replace(microsecond=0)
            await db.execute(update(Subscription).values(_expire=now + timedelta(milliseconds=500)))
            assert await tunnels.tunnel_grants(db, profile, now) == []
            await db.execute(update(Subscription).values(_expire=now + timedelta(seconds=1)))
            expiring = await tunnels.tunnel_grants(db, profile, now)
            assert expiring[0]["expires_at"] == int(now.timestamp()) + 1
            await db.execute(update(Subscription).values(_expire=None))
            policy.enabled = False
            assert await tunnels.tunnel_grants(db, profile, datetime.now(UTC)) == []
            policy.enabled = True
            await db.execute(update(Group).values(is_disabled=True))
            assert await tunnels.tunnel_grants(db, profile, datetime.now(UTC)) == []
    finally:
        await engine.dispose()
