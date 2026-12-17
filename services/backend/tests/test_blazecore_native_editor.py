"""Native BlazeCore operator JSON, synthetic credentials and isolated SQL state."""

import asyncio
import hashlib
import json
from datetime import UTC, datetime
from uuid import uuid4

import pytest
from cryptography.fernet import Fernet
from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import insert, select, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.blazecore_control.domain.release import (
    BLAZE_CAPABILITY,
    BLAZE_MANAGEMENT_CAPABILITY,
    BLAZE_STABLE_IMAGE,
    blaze_pilot_config,
)
from app.blazecore_grants.adapters import xhttp_subscription_inbound
from app.blazecore_native_gate.adapters import read_native_editor, set_native_editor
from app.blazecore_native_gate.adapters.document import (
    BLAZE_NATIVE_CAPABILITY,
    BlazeNativeEditorInput,
    decode_native_entries,
    validate_native_entries,
)
from app.blazecore_profile.adapters import profile_payload, public_profile
from app.blazecore_profile.domain import BLAZE_PROFILE_CAPABILITY
from app.blazecore_usage.adapters import BLAZE_ACCESS_CAPABILITY
from app.blazecore_xhttp.adapters import XHTTPPublication, decode_xhttp_publications
from app.db.base import Base
from app.db.models import (
    node_agent_blazecore_desired,
    node_agent_blazecore_profiles,
    node_agent_registrations,
)

CAPABILITIES = [BLAZE_CAPABILITY, BLAZE_MANAGEMENT_CAPABILITY, BLAZE_ACCESS_CAPABILITY,
                BLAZE_PROFILE_CAPABILITY, BLAZE_NATIVE_CAPABILITY]


def native_fixture():
    return [{
        "name": "fixture-proxy", "address": "127.0.0.1:12345", "transport": "tcp",
        "protocol": {"type": "socks", "username": "synthetic-user", "password": "synthetic-secret", "udp_enabled": False},
        "rules": [{"conditions": {"any_destination": True}, "action": "allow",
                   "client_chain": {"protocol": {"type": "direct"}}}],
    }]


def xhttp_fixture():
    return [{
        "name": "native-packet-up", "address": "10.0.56.1:28401", "transport": "tcp",
        "protocol": {"type": "xhttp", "path": "/up", "mode": "packet-up",
                     "protocol": {"type": "vless", "decryption": "synthetic-mlkem-private",
                                  "managed_users": True},
                     "xPaddingBytes": "50-100", "sessionIDPlacement": "path"},
        "rules": [{"conditions": {"any_destination": True}, "action": "allow",
                   "client_chain": {"protocol": {"type": "direct"}}}],
    }]


def xhttp_publication(**changes):
    values = {
        "name": "native-packet-up", "public_host": "edge.example.test", "public_port": 443,
        "tls_sni": "edge.example.test", "http_host": "edge.example.test",
        "ingress_owner": "waylane-ingress", "client_encryption": "synthetic-mlkem-client",
        "enabled": True,
    }
    return XHTTPPublication(**(values | changes))


def test_native_publication_rejects_unmanaged_and_incomplete_routes():
    entries = xhttp_fixture()
    publication = xhttp_publication()
    data = dict(expected_generation=1, expected_revision=0, entries=entries,
                publications=[publication])
    assert BlazeNativeEditorInput(**data).publications == [publication]
    for changes in (
        {"public_host": "127.0.0.1"}, {"tls_sni": "localhost"},
        {"public_port": 0}, {"public_port": "443"}, {"ingress_owner": ""},
        {"client_encryption": "none"}, {"enabled": "true"},
        {"http_host": "edge.example.test\r\nAuthorization: bypass"},
    ):
        with pytest.raises(ValidationError):
            BlazeNativeEditorInput(**(data | {"publications": [xhttp_publication(**changes)]}))
    with pytest.raises(ValidationError):
        BlazeNativeEditorInput(**(data | {"publications": [publication, publication]}))
    with pytest.raises(ValidationError):
        BlazeNativeEditorInput(**(data | {"entries": native_fixture()}))
    with pytest.raises(ValidationError):
        BlazeNativeEditorInput(**(data | {"entries": [
            {**entries[0], "protocol": {**entries[0]["protocol"], "mode": "stream-one"}}
        ]}))
    with pytest.raises(ValidationError):
        BlazeNativeEditorInput(**(data | {"entries": [
            {**entries[0], "protocol": {**entries[0]["protocol"], "protocol": {
                "type": "vless", "managed_users": False, "decryption": "synthetic-private"}}}
        ]}))
    inbound = xhttp_subscription_inbound("qa-node", publication, entries[0])
    assert inbound.network == "xhttp" and inbound.protocol == "vless"
    assert inbound.transport_config.path == "/up"
    assert inbound.transport_config.x_padding_bytes == "50-100"
    assert inbound.transport_config.session_placement == "path"
    assert inbound.encryption == "synthetic-mlkem-client"
    assert inbound.port == 443 and inbound.tls_config.sni == "edge.example.test"


def test_native_input_is_bounded_and_guarded(monkeypatch):
    entry = native_fixture()[0]
    assert BlazeNativeEditorInput(expected_generation=1, expected_revision=0, entries=[entry]).entries == [entry]
    assert validate_native_entries([entry], {"vless": 18443}) == ["fixture-proxy"]
    for changed in (
        {**entry, "name": "waylane-overwrite"},
        {**entry, "address": "0.0.0.0:12345"},
        {**entry, "address": "127.0.0.1:443"},
        {**entry, "management_api": True},
        {**entry, "protocol": {"type": "unsupported"}},
    ):
        with pytest.raises(ValidationError):
            BlazeNativeEditorInput(expected_generation=1, expected_revision=0, entries=[changed])
    with pytest.raises(ValueError):
        validate_native_entries([entry], {"vless": 12345})
    with pytest.raises(ValidationError):
        BlazeNativeEditorInput(expected_generation=1, expected_revision=0,
                               entries=[entry, {**entry, "name": "duplicate", "address": "127.0.0.1:12345"}])
    assert BlazeNativeEditorInput(expected_generation=1, expected_revision=0, entries=[]).entries == []

def test_native_protocols_groups_and_socket_ownership():
    group = {
        "client_group": "synthetic-balance", "type": "round-robin",
        "client_chains": [
            {"chain": [{"address": "edge.example.org:443", "protocol": {
                "type": "reality", "public_key": "synthetic-public-key",
                "sni_hostname": "edge.example.org", "protocol": {
                    "type": "vless", "user_id": "550e8400-e29b-41d4-a716-446655440000",
                },
            }}]},
        ],
    }
    certificate = {"pem": "synthetic-cert", "data": "synthetic-inline-pem"}
    tls = {
        "name": "synthetic-reality", "address": "0.0.0.0:12346",
        "protocol": {"type": "tls", "reality_targets": {
            "example.org": {"private_key": "synthetic-private-key",
                            "short_ids": ["01020304"], "dest": "example.org:443",
                            "protocol": {"type": "vless", "user_id": "550e8400-e29b-41d4-a716-446655440000"}},
        }},
    }
    quic = {
        "name": "synthetic-hysteria2", "address": "0.0.0.0:12347",
        "transport": "quic", "quic_settings": {"cert": "synthetic-cert", "key": "synthetic-cert"},
        "protocol": {"type": "hysteria2", "password": "synthetic-password"},
    }
    wireguard = {
        "name": "synthetic-wireguard", "address": "0.0.0.0:51820",
        "protocol": {"type": "wireguard", "traffic": "raw_ip", "peers": [
            {"public_key": "synthetic-public-key", "allowed_ips": ["10.77.0.2/32"]},
        ]},
        "rules": [{"masks": "10.77.0.0/24", "action": "allow"}],
    }
    entries = [group, certificate, tls, quic, wireguard]
    assert validate_native_entries(entries, {}) == [
        "synthetic-hysteria2", "synthetic-reality", "synthetic-wireguard",
    ]
    assert BlazeNativeEditorInput(expected_generation=1, expected_revision=0, entries=entries).entries == entries
    with pytest.raises(ValueError):
        validate_native_entries(entries, {"vless": 12346})
    with pytest.raises(ValueError):
        validate_native_entries(entries + [{**quic, "name": "duplicate-udp", "address": "0.0.0.0:51820"}], {})
    with pytest.raises(ValueError):
        validate_native_entries([group, {**certificate, "pem": "synthetic-balance"}], {})
    with pytest.raises(ValueError):
        validate_native_entries([{**certificate, "path": "/etc/shadow"}], {})
    with pytest.raises(ValueError):
        validate_native_entries([{**wireguard, "name": "waylane-core"}], {})
    with pytest.raises(ValueError):
        validate_native_entries([{**quic, "quic_settings": {}}], {})
    with pytest.raises(ValueError):
        validate_native_entries([{**group, "type": "round-robin", "url": "http://example.org"}], {})


def test_native_editor_encrypted_cas_and_clear(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def exercise():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path}/native.db")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        node = str(uuid4())
        try:
            async with sessions() as db:
                await db.execute(insert(node_agent_registrations).values(
                    node_uuid=node, secret_hash=hashlib.sha256(b"test-only").hexdigest(),
                    invitation_id=None, display_name="native-config-qa", agent_version="test",
                    status="approved", capabilities=CAPABILITIES, created_at=datetime.now(UTC)))
                await db.execute(insert(node_agent_blazecore_desired).values(
                    node_uuid=node, generation=1, applied_generation=1, action="deploy",
                    image=BLAZE_STABLE_IMAGE, config=blaze_pilot_config(BLAZE_STABLE_IMAGE),
                    runtime_status="running", updated_at=datetime.now(UTC)))
                await db.commit()
            async with sessions() as db:
                await db.execute(update(node_agent_registrations).where(
                    node_agent_registrations.c.node_uuid == node
                ).values(capabilities=CAPABILITIES[:-1]))
                await db.commit()
            async with sessions() as db:
                expanded = [{"client_group": "test-pool", "client_chains": [
                    {"chain": [{"address": "edge.example.org:1080", "protocol": {"type": "socks"}}]},
                ]}]
                with pytest.raises(HTTPException) as unsupported:
                    await set_native_editor(db, node, BlazeNativeEditorInput(
                        expected_generation=1, expected_revision=0, entries=expanded))
                assert unsupported.value.status_code == 409
                await db.rollback()
            async with sessions() as db:
                await db.execute(update(node_agent_registrations).where(
                    node_agent_registrations.c.node_uuid == node
                ).values(capabilities=CAPABILITIES))
                await db.commit()
            async with sessions() as db:
                candidate = native_fixture()
                first = await set_native_editor(db, node, BlazeNativeEditorInput(
                    expected_generation=1, expected_revision=0, entries=candidate))
                assert first["revision"] == 1 and first["status"] == "pending"
                row = (await db.execute(select(node_agent_blazecore_profiles))).mappings().one()
                assert row["encrypted_native_config"] is not None
                assert "synthetic-secret" not in row["encrypted_native_config"]
                assert row["native_summary"] == {"listener_count": 1, "names": ["fixture-proxy"], "ports": [12345]}
                assert decode_native_entries(row["encrypted_native_config"]) == candidate
                assert (await read_native_editor(db, node)) == {"revision": 1, "entries": candidate, "publications": []}
                payload = await profile_payload(db, dict(row))
                assert payload["native_entries"] == candidate
                assert "encrypted_native_config" not in public_profile(dict(row))
                assert "native_entries" not in public_profile(dict(row))
            async with sessions() as db:
                with pytest.raises(HTTPException) as stale:
                    await set_native_editor(db, node, BlazeNativeEditorInput(
                        expected_generation=1, expected_revision=0, entries=[]))
                assert stale.value.status_code == 409
                await db.rollback()
            async with sessions() as db:
                second = await set_native_editor(db, node, BlazeNativeEditorInput(
                    expected_generation=1, expected_revision=1, entries=[]))
                assert second["revision"] == 2
                row = (await db.execute(select(node_agent_blazecore_profiles))).mappings().one()
                assert row["encrypted_native_config"] is None and row["native_summary"] is None
                assert (await read_native_editor(db, node)) == {"revision": 2, "entries": [], "publications": []}
                assert (await profile_payload(db, dict(row)))["native_entries"] == []
            async with sessions() as db:
                group = [{"client_group": "synthetic-pool", "type": "round-robin",
                          "client_chains": [{"chain": [{"address": "edge.example.org:1080",
                                                        "protocol": {"type": "socks"}}]}]}]
                third = await set_native_editor(db, node, BlazeNativeEditorInput(
                    expected_generation=1, expected_revision=2, entries=group))
                assert third["revision"] == 3 and third["native_summary"]["groups"] == ["synthetic-pool"]
                row = (await db.execute(select(node_agent_blazecore_profiles))).mappings().one()
                assert row["encrypted_native_config"] is not None
                assert decode_native_entries(row["encrypted_native_config"]) == group
                assert (await profile_payload(db, dict(row)))["native_entries"] == group
            async with sessions() as db:
                entries, publications = xhttp_fixture(), [xhttp_publication()]
                fourth = await set_native_editor(db, node, BlazeNativeEditorInput(
                    expected_generation=1, expected_revision=3,
                    entries=entries, publications=publications))
                assert fourth["revision"] == 4
                row = (await db.execute(select(node_agent_blazecore_profiles))).mappings().one()
                assert row["xhttp_publications_revision"] == 4
                assert row["encrypted_xhttp_publications"] is not None
                assert "synthetic-mlkem-client" not in row["encrypted_xhttp_publications"]
                assert decode_xhttp_publications(row["encrypted_xhttp_publications"]) == publications
                assert (await read_native_editor(db, node)) == {
                    "revision": 4, "entries": entries,
                    "publications": [p.model_dump() for p in publications]}
                payload = await profile_payload(db, dict(row))
                assert payload["native_entries"] == entries
                assert "publications" not in payload and "client_encryption" not in str(payload)
                assert "encrypted_xhttp_publications" not in public_profile(dict(row))
        finally:
            await engine.dispose()
    asyncio.run(exercise())


def test_encrypted_state_rejects_mismatched_key(monkeypatch):
    from app.tls_material.adapters.vault import encrypt_private_key
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    raw = encrypt_private_key(json.dumps(native_fixture()))
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    with pytest.raises(ValueError, match="unavailable"):
        decode_native_entries(raw)
