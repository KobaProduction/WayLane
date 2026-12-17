"""Whole profile/admission/export/accounting contract, on an isolated DB."""
import asyncio
import hashlib
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from cryptography import x509
from cryptography.fernet import Fernet
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID
from google.protobuf.json_format import MessageToDict
from pydantic import ValidationError
from sqlalchemy import insert, select, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.blazecore_control.domain.release import (
    BLAZE_CAPABILITY,
    BLAZE_CORE_ID,
    BLAZE_MANAGEMENT_CAPABILITY,
    BLAZE_STABLE_IMAGE,
)
from app.blazecore_grants.adapters import confirmed_blazecore_endpoints
from app.blazecore_native_gate.adapters.document import BLAZE_NATIVE_CAPABILITY
from app.blazecore_profile.adapters import certificate_covers_host
from app.blazecore_profile.domain import BLAZE_PROFILE_CAPABILITY
from app.blazecore_usage.adapters import BLAZE_ACCESS_CAPABILITY
from app.db.base import Base
from app.db.crud.settings import read_blazecore_traffic_accounting, write_blazecore_traffic_accounting
from app.db.crud.subscription import revoke_subscription_sub
from app.db.models import (
    Group,
    Settings,
    Subscription,
    node_agent_blazecore_profiles,
    node_agent_registrations,
    subscriptions_groups_association,
)
from app.db.tls import tls_presets
from app.models.blazecore_profile import BlazeProfileInput
from app.models.blazecore_release import BlazeDesiredInput
from app.models.settings import TrafficAccountingSettings
from app.node_binary_transport import adapters as control
from app.routers.node_registry import (
    BlazeGroupInput,
    set_blazecore_access,
    set_blazecore_profile,
    set_desired_blazecore,
)
from app.tls_material.adapters.pems import validate_certificate_pair
from app.tls_material.adapters.vault import encrypt_private_key

HOST = "vpn.example.test"
CAPS = [BLAZE_CAPABILITY, BLAZE_MANAGEMENT_CAPABILITY, BLAZE_ACCESS_CAPABILITY,
        BLAZE_PROFILE_CAPABILITY, BLAZE_NATIVE_CAPABILITY]


def pair():
    key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, HOST)])
    now = datetime.now(UTC)
    cert = (x509.CertificateBuilder().subject_name(name).issuer_name(name)
            .public_key(key.public_key()).serial_number(x509.random_serial_number())
            .not_valid_before(now - timedelta(minutes=5)).not_valid_after(now + timedelta(days=1))
            .add_extension(x509.SubjectAlternativeName([x509.DNSName(HOST)]), critical=False)
            .sign(key, hashes.SHA256()))
    return (cert.public_bytes(serialization.Encoding.PEM).decode(),
            key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                              serialization.NoEncryption()).decode())


def test_blaze_public_profile_validation():
    base = dict(expected_generation=1, expected_revision=0, host=HOST, preset_id=uuid4(), ports={"vless": 18443})
    assert BlazeProfileInput(**base).ports == {"vless": 18443}
    for values in (
        {"host": "https://vpn.example.test"}, {"host": "127.0.0.1"}, {"host": "localhost"},
        {"ports": {"vless": 443}}, {"ports": {"vless": "18443"}},
        {"ports": {"vless": 18443, "trojan": 18443}}, {"ports": {"socks": 18443}},
        {"ports": {}}, {"preset_id": None}, {"private_key": "do not persist"},
    ):
        with pytest.raises(ValidationError):
            BlazeProfileInput(**(base | values))
    cert, _ = pair()
    assert certificate_covers_host(cert, HOST)
    assert not certificate_covers_host(cert, "wrong.example.test")


def test_blaze_profile_wss_export_and_accounting(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    async def exercise():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path}/profile.db")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        monkeypatch.setattr(control, "SessionLocal", sessions)
        node_uuid, subject, epoch, preset = uuid4(), uuid4(), uuid4(), uuid4()
        node = str(node_uuid)
        token = f"wl_node_{node}_synthetic"
        cert, key = pair()
        settings = {"vless": {"id": str(uuid4())}, "vmess": {"id": str(uuid4())}, "trojan": {"password": "synthetic-password"}}
        def pop(session, kind):
            frame = session.outgoing.get_nowait()
            assert frame.kind == kind
            return frame
        async def report(session, revision, runtime_generation, *, expiry=None, up="0", down="0", sync_id=None):
            subjects = [] if expiry is None else [{
                "subscription_uuid": str(subject), "expires_at": expiry,
                "active_sessions": 0, "uplink": up, "downlink": down,
            }]
            await session.receive(control.new_message("blazecore_access", node, core_id=BLAZE_CORE_ID, generation=1,
                payload={"epoch": str(epoch), "revision": str(revision), "runtime_generation": str(runtime_generation),
                         "subjects": subjects, **({"applied_sync_id": sync_id} if sync_id else {})}))
        try:
            async with sessions() as db:
                group = Group(name="Blaze public QA", inbounds=[])
                db.add_all([group, Subscription(uuid=subject, entitlement="active", proxy_settings=settings),
                            Settings(webhook={}, notification_enable={}, subscription={}, hwid={}, general={})])
                await db.flush()
                group_id = group.id
                await db.execute(insert(subscriptions_groups_association).values(subscription_uuid=subject, groups_id=group_id))
                await db.execute(insert(node_agent_registrations).values(
                    node_uuid=node, secret_hash=hashlib.sha256(token.encode()).hexdigest(),
                    invitation_id=None, display_name="blaze-public-qa", agent_version="test",
                    status="approved", capabilities=CAPS, created_at=datetime.now(UTC)))
                await db.execute(insert(tls_presets).values(
                    id=str(preset), name="QA certificate", certificate_pem=cert,
                    encrypted_private_key=encrypt_private_key(key), **validate_certificate_pair(cert,key)))
                await db.commit()
                await set_desired_blazecore(node_uuid, BlazeDesiredInput(action="deploy", expected_generation=0,
                    image=BLAZE_STABLE_IMAGE), db=db, _=object())
            session = control.AgentBinarySession(node, token)
            await session.receive(control.new_message("hello", node))
            capabilities = MessageToDict(pop(session,"hello_ack").payload)["server_capabilities"]
            assert BLAZE_PROFILE_CAPABILITY in capabilities
            assert capabilities.count(BLAZE_NATIVE_CAPABILITY) == 1
            await session.receive(control.new_message("telemetry", node, payload={"node_version":"test","capabilities":CAPS}))
            await session.push_desired()
            pop(session, "desired")
            await session.receive(control.new_message("result",node,core_id=BLAZE_CORE_ID,generation=1,status="running"))
            pop(session,"ack")
            await report(session,0,1)
            async with sessions() as db:
                await set_blazecore_access(node_uuid,BlazeGroupInput(expected_generation=1,group_id=group_id),db=db,_=object())
                body=BlazeProfileInput(expected_generation=1,expected_revision=0,host=HOST,preset_id=preset,
                    ports={"vless":18443,"vmess":18444,"trojan":18445})
                await set_blazecore_profile(node_uuid,body,db=db,_=object())
                row=(await db.execute(select(node_agent_blazecore_profiles))).mappings().one()
                assert "certificate" not in row and "private_key" not in row
                assert await confirmed_blazecore_endpoints(db,subject)==[]
            await session.push_desired()
            config=MessageToDict(pop(session,"blazecore_config").payload)
            assert config["certificate"]==cert and config["private_key"]==key
            assert config["native_entries"] == []
            assert session.outgoing.empty(), "pending public profile must not issue grants"
            await session.receive(control.new_message("blazecore_config_result",node,core_id=BLAZE_CORE_ID,generation=1,
                payload={"revision":1,"status":"applied","epoch":str(epoch),"native_generation":"2"}))
            await report(session,0,2)
            await session.push_desired()
            sync=MessageToDict(pop(session,"blazecore_sync").payload)
            assert sync["profile_revision"]=="1"
            grant=sync["grants"][0]
            assert {c["protocol"] for c in grant["credentials"]}=={"vmess","trojan"}
            expiry=grant["expires_at"]
            sync_id=sync["sync_id"]
            async with sessions() as db:
                assert await confirmed_blazecore_endpoints(db,subject)==[]
            await report(session,1,2,expiry=expiry,sync_id=sync_id,up="5",down="7")
            async with sessions() as db:
                endpoints=await confirmed_blazecore_endpoints(db,subject)
                assert {inbound.protocol for inbound,_ in endpoints}=={"vless","vmess","trojan"}
                assert all(inbound.address==HOST and inbound.tls_config.tls=="tls" for inbound,_ in endpoints)
                assert not (await read_blazecore_traffic_accounting(db)).enabled
                assert (await db.get(Subscription,subject)).used_traffic==0
                rotated = dict(settings, vless={"id": str(uuid4())})
                await db.execute(update(Subscription).where(Subscription.uuid==subject).values(proxy_settings=rotated))
                await db.commit()
                assert await confirmed_blazecore_endpoints(db,subject)==[]
                await db.execute(update(Subscription).where(Subscription.uuid==subject).values(proxy_settings=settings))
                await db.commit()
                await write_blazecore_traffic_accounting(db,TrafficAccountingSettings(enabled=True))
            # The first confirmed sample establishes a billing baseline.
            await report(session,1,2,expiry=expiry,sync_id=sync_id,up="10",down="12")
            await report(session,1,2,expiry=expiry,sync_id=sync_id,up="13",down="17")
            await report(session,1,2,expiry=expiry,sync_id=sync_id,up="13",down="17")
            async with sessions() as db:
                assert (await db.get(Subscription,subject)).used_traffic==8
                await write_blazecore_traffic_accounting(db,TrafficAccountingSettings(enabled=False))
                original_keys = (await db.get(Subscription, subject)).proxy_settings
                await revoke_subscription_sub(db, await db.get(Subscription, subject))
                assert await confirmed_blazecore_endpoints(db, subject) == []
            await session.push_desired()
            first_rotation = MessageToDict(pop(session, "blazecore_sync").payload)
            assert first_rotation["revision"] == "1"
            async with sessions() as db:
                subscription = await db.get(Subscription, subject)
                await revoke_subscription_sub(db, subscription)
                latest_keys = subscription.proxy_settings
                for protocol in ("vless", "vmess", "trojan"):
                    assert latest_keys[protocol] != original_keys[protocol]
                assert await confirmed_blazecore_endpoints(db, subject) == []
            await session.push_desired()
            second_rotation = MessageToDict(pop(session, "blazecore_sync").payload)
            assert second_rotation["revision"] == "1"
            assert first_rotation["sync_id"] != second_rotation["sync_id"]
            assert first_rotation["grants"][0]["credential_uuid"] != second_rotation["grants"][0]["credential_uuid"]
            # The first command wins native CAS. The second was based on
            # revision 1, so it cannot have been applied at revision 2.
            await report(session, 2, 2, expiry=first_rotation["grants"][0]["expires_at"],
                         sync_id=first_rotation["sync_id"], up="13", down="17")
            async with sessions() as db:
                assert await confirmed_blazecore_endpoints(db, subject) == []
            await session.push_desired()
            retry = MessageToDict(pop(session, "blazecore_sync").payload)
            assert retry["revision"] == "2"
            assert retry["sync_id"] != second_rotation["sync_id"]
            assert retry["grants"][0]["credential_uuid"] == latest_keys["vless"]["id"]
            extras = {item["protocol"]: item for item in retry["grants"][0]["credentials"]}
            assert extras["vmess"]["uuid"] == latest_keys["vmess"]["id"]
            assert extras["trojan"]["password"] == latest_keys["trojan"]["password"]
            await report(session, 3, 2, expiry=retry["grants"][0]["expires_at"],
                         sync_id=retry["sync_id"], up="13", down="17")
            async with sessions() as db:
                exports = {inbound.protocol: credential for inbound, credential
                           in await confirmed_blazecore_endpoints(db, subject)}
                assert exports == {
                    "vless": {"id": latest_keys["vless"]["id"]},
                    "vmess": {"id": latest_keys["vmess"]["id"], "alterId": 0},
                    "trojan": {"password": latest_keys["trojan"]["password"]},
                }
                await set_blazecore_profile(node_uuid,BlazeProfileInput(expected_generation=1,expected_revision=1),db=db,_=object())
                assert await confirmed_blazecore_endpoints(db,subject)==[]
            await session.push_desired()
            disabled=MessageToDict(pop(session,"blazecore_config").payload)
            assert disabled["ports"]=={} and "private_key" not in disabled
            revoke=MessageToDict(pop(session,"blazecore_sync").payload)
            assert revoke["grants"]==[]
        finally:
            await engine.dispose()
    asyncio.run(exercise())


def test_blaze_profile_migration_preserves_usage(tmp_path):
    import importlib.util
    from pathlib import Path

    from alembic.migration import MigrationContext
    from alembic.operations import Operations
    from sqlalchemy import create_engine, inspect

    from app.db.models import node_agent_blazecore_usage

    root = Path(__file__).resolve().parents[1] / "app/db/migrations/versions"

    def load(name):
        spec = importlib.util.spec_from_file_location(name, root / name)
        assert spec and spec.loader
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module

    old = load("7b2e9c04a613_blazecore_access_usage.py")
    new = load("9c31a7de620b_blazecore_profiles.py")
    editor = load("e42b81d3f0ac_blazecore_native_config.py")
    publication = load("8bbf4e3a79c2_blazecore_xhttp_publications.py")
    catalog = load("71e63d5b9c10_blazecore_saved_configs.py")
    engine = create_engine(f"sqlite:///{tmp_path}/migration.db")
    try:
        with engine.begin() as conn:
            conn.exec_driver_sql("CREATE TABLE node_agent_registrations (node_uuid VARCHAR(36) PRIMARY KEY)")
            conn.exec_driver_sql("CREATE TABLE groups (id INTEGER PRIMARY KEY)")
            conn.exec_driver_sql("CREATE TABLE tls_presets (id VARCHAR(36) PRIMARY KEY)")
            conn.exec_driver_sql("CREATE TABLE preserved_xray (generation INTEGER)")
            old.op = new.op = Operations(MigrationContext.configure(conn))
            old.upgrade()
            before = {c["name"] for c in inspect(conn).get_columns(node_agent_blazecore_usage.name)}
            new.upgrade()
            assert {c["name"] for c in inspect(conn).get_columns(node_agent_blazecore_usage.name)} == {
                c.name for c in node_agent_blazecore_usage.columns}
            existing_columns = {c["name"] for c in inspect(conn).get_columns(node_agent_blazecore_profiles.name)}
            native_columns = {"encrypted_native_config", "native_summary"}
            public_columns = {"encrypted_xhttp_publications", "xhttp_publications_revision"}
            catalog_columns = {"source_config_id", "source_config_revision"}
            all_columns = {c.name for c in node_agent_blazecore_profiles.columns}
            assert existing_columns == all_columns - native_columns - public_columns - catalog_columns
            editor.op = Operations(MigrationContext.configure(conn))
            editor.upgrade()
            assert {c["name"] for c in inspect(conn).get_columns(node_agent_blazecore_profiles.name)} == all_columns - public_columns - catalog_columns
            publication.op = Operations(MigrationContext.configure(conn))
            publication.upgrade()
            assert {c["name"] for c in inspect(conn).get_columns(node_agent_blazecore_profiles.name)} == all_columns - catalog_columns
            catalog.op = Operations(MigrationContext.configure(conn))
            catalog.upgrade()
            assert "blazecore_saved_configs" in inspect(conn).get_table_names()
            assert {c["name"] for c in inspect(conn).get_columns(node_agent_blazecore_profiles.name)} == all_columns
            catalog.downgrade()
            assert "blazecore_saved_configs" not in inspect(conn).get_table_names()
            publication.downgrade()
            editor.downgrade()
            assert {c["name"] for c in inspect(conn).get_columns(node_agent_blazecore_profiles.name)} == existing_columns
            new.downgrade()
            assert {c["name"] for c in inspect(conn).get_columns(node_agent_blazecore_usage.name)} == before
            assert "preserved_xray" in inspect(conn).get_table_names()
            assert node_agent_blazecore_profiles.name not in inspect(conn).get_table_names()
    finally:
        engine.dispose()


def test_confirmed_native_xhttp_export_is_revision_and_lease_bound(tmp_path, monkeypatch):
    """Native XHTTP is exported only through an explicitly enabled, applied mapping."""
    import json

    from app.blazecore_usage.adapters import blaze_credential_digest, blaze_credentials
    from app.blazecore_xhttp.adapters import XHTTPPublication, encode_xhttp_publications
    from app.db.models import (
        node_agent_blazecore_desired,
        node_agent_blazecore_groups,
        node_agent_blazecore_usage,
    )
    from app.subscription.adapters.renderers.links import StandardLinks
    from app.subscription.adapters.renderers.xray import XrayConfiguration
    from app.tls_material.adapters.vault import encrypt_private_key

    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    async def exercise():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path}/xhttp.db")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        node, subject, epoch = uuid4(), uuid4(), uuid4()
        now = datetime.now(UTC)
        settings = {"vless": {"id": str(uuid4())}}
        publication = XHTTPPublication(
            name="native-qa", public_host="edge.example.test", public_port=443,
            tls_sni="edge.example.test", http_host="edge.example.test",
            ingress_owner="test-ingress", client_encryption="mlkem768x25519plus.native.synthetic",
            enabled=True,
        )
        entries = [{
            "name": "native-qa", "address": "10.0.56.1:28401", "transport": "tcp",
            "protocol": {"type": "xhttp", "path": "/private-up", "mode": "packet-up",
                         "xPaddingBytes": "50-100", "sessionIDKey": "session",
                         "protocol": {"type": "vless", "managed_users": True,
                                      "decryption": "synthetic-server"}},
            "rules": [{"conditions": {"any_destination": True}, "action": "block"}],
        }]
        grant = blaze_credentials(subject, settings, set())
        assert grant is not None
        try:
            async with sessions() as db:
                group = Group(name="Blaze native QA", inbounds=[])
                db.add_all([group, Subscription(uuid=subject, entitlement="active",
                                                proxy_settings=settings)])
                await db.flush()
                await db.execute(insert(subscriptions_groups_association).values(
                    subscription_uuid=subject, groups_id=group.id))
                await db.execute(insert(node_agent_registrations).values(
                    node_uuid=str(node), secret_hash="synthetic", invitation_id=None,
                    display_name="native-xhttp-qa", agent_version="test", status="approved",
                    capabilities=CAPS, created_at=now, last_seen_at=now))
                await db.execute(insert(node_agent_blazecore_desired).values(
                    node_uuid=str(node), generation=1, applied_generation=1, action="deploy",
                    image=BLAZE_STABLE_IMAGE, config=control.blaze_pilot_config(BLAZE_STABLE_IMAGE),
                    runtime_status="running", updated_at=now))
                await db.execute(insert(node_agent_blazecore_groups).values(
                    node_uuid=str(node), generation=1, group_id=group.id))
                await db.execute(insert(node_agent_blazecore_profiles).values(
                    node_uuid=str(node), generation=1, revision=2, applied_revision=2,
                    host=None, ports={}, status="applied", epoch=str(epoch),
                    native_generation="2", updated_at=now, reported_at=now,
                    encrypted_native_config=encrypt_private_key(json.dumps(entries)),
                    encrypted_xhttp_publications=encode_xhttp_publications([publication]),
                    xhttp_publications_revision=2))
                await db.execute(insert(node_agent_blazecore_usage).values(
                    node_uuid=str(node), epoch=str(epoch), subscription_uuid=subject,
                    generation=1, uplink="0", downlink="0", issued_at=now,
                    lease_expires_at=str(int(now.timestamp()) + 90),
                    confirmed_profile_revision=2, confirmed_credential_digest=blaze_credential_digest(grant),
                    lease_observed_at=now))
                await db.commit()
                endpoints = await confirmed_blazecore_endpoints(db, subject)
                assert len(endpoints) == 1
                inbound, credentials = endpoints[0]
                assert credentials == {"id": settings["vless"]["id"]}
                assert inbound.network == "xhttp" and inbound.address == "edge.example.test"
                assert inbound.port == 443 and inbound.encryption == publication.client_encryption
                assert inbound.transport_config.path == "/private-up"
                assert inbound.transport_config.x_padding_bytes == "50-100"
                links = StandardLinks()
                links.add(inbound.remark, inbound.address, inbound, credentials)
                assert "mode=packet-up" in links.render()
                assert "encryption=mlkem768x25519plus.native.synthetic" in links.render()
                xray = XrayConfiguration(xray_template_content='{"outbounds":[]}')
                xray.add(inbound.remark, inbound.address, inbound, credentials)
                result = json.loads(xray.render())
                assert result[0]["outbounds"][0]["streamSettings"]["network"] == "xhttp"
                assert result[0]["outbounds"][0]["settings"]["vnext"][0]["users"][0]["encryption"] == publication.client_encryption
                await db.execute(update(node_agent_blazecore_profiles).values(
                    encrypted_xhttp_publications=encode_xhttp_publications([
                        publication.model_copy(update={"enabled": False})])))
                await db.commit()
                assert await confirmed_blazecore_endpoints(db, subject) == []
                await db.execute(update(node_agent_blazecore_profiles).values(
                    encrypted_xhttp_publications=encode_xhttp_publications([publication])))
                await db.execute(update(node_agent_blazecore_profiles).values(
                    xhttp_publications_revision=1))
                await db.commit()
                assert await confirmed_blazecore_endpoints(db, subject) == []
                await db.execute(update(node_agent_blazecore_profiles).values(
                    xhttp_publications_revision=2, status="pending"))
                await db.commit()
                assert await confirmed_blazecore_endpoints(db, subject) == []
                await db.execute(update(node_agent_blazecore_profiles).values(status="applied"))
                await db.execute(update(node_agent_blazecore_usage).values(
                    confirmed_profile_revision=1))
                await db.commit()
                assert await confirmed_blazecore_endpoints(db, subject) == []
                await db.execute(update(node_agent_blazecore_usage).values(
                    confirmed_profile_revision=2))
                await db.execute(update(Subscription).where(Subscription.uuid == subject).values(
                    proxy_settings={"vless": {"id": str(uuid4())}}))
                await db.commit()
                assert await confirmed_blazecore_endpoints(db, subject) == []
                # A DEV-only unpaid subscription can use the same confirmed
                # native lease; production or Core-owned state cannot.
                await db.execute(update(Subscription).where(Subscription.uuid == subject).values(
                    proxy_settings=settings, entitlement="payment_required"))
                await db.commit()
                monkeypatch.setattr("config.subscription_env_settings.dev_allow_unpaid", True)
                monkeypatch.setenv("DEPLOYMENT_ENVIRONMENT", "development")
                assert len(await confirmed_blazecore_endpoints(db, subject)) == 1
                monkeypatch.setenv("DEPLOYMENT_ENVIRONMENT", "production")
                assert await confirmed_blazecore_endpoints(db, subject) == []
                monkeypatch.setenv("DEPLOYMENT_ENVIRONMENT", "development")
                await db.execute(update(Subscription).where(Subscription.uuid == subject).values(
                    entitlement_revision=1))
                await db.commit()
                assert await confirmed_blazecore_endpoints(db, subject) == []
        finally:
            await engine.dispose()
    asyncio.run(exercise())
