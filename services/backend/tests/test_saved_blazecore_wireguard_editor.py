"""Visual saved WireGuard/AWG form: protected reads, bounded edits, CAS and Node isolation."""

import asyncio
import base64
import json
import os
from copy import deepcopy
from uuid import UUID

import pytest
from cryptography.fernet import Fernet
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.blazecore_native_gate.adapters.document import BlazeNativeEditorInput
from app.core_configs_catalog.adapters import editor as application, inbound_queries, repository
from app.core_configs_catalog.domain.wireguard import (
    editable_wg_listener,
    new_wg_listener,
    public_wg_listeners,
    update_wg_listener,
)
from app.db.base import Base
from app.db.models import node_agent_blazecore_profiles
from app.routers import core_catalog_fields_http as native_fields
from app.routers.saved_core_configs import (
    AmneziaWGInput,
    WireguardCreateInput,
    WireguardUpdateInput,
    list_saved_wireguard_listeners,
)
from tests.core_editor_fixtures import modern_draft, read_modern_entries


def keys():
    return base64.b64encode(os.urandom(32)).decode(), base64.b64encode(os.urandom(32)).decode()


def sample(*, awg=False):
    private, public = keys()
    obfs = {"version": "3.1", "s1": 12, "s2": 24, "h1": 101, "h2": 201, "h3": 301, "h4": 401} if awg else None
    return new_wg_listener(
        name="wg-native", bind_host="0.0.0.0", port=51821, private_key=private,
        address="10.77.0.1/24", peer_public_key=public,
        peer_allowed_ip="10.77.0.2/32", mtu=1408, amnezia=obfs,
    )


def test_wg_draft_uses_current_native_listener_shape_and_no_server_secret_in_projection():
    entry = sample(awg=True)
    assert entry["transport"] == "udp"
    assert entry["protocol"]["type"] == "wireguard"
    assert entry["rules"] == [{"masks": ["10.77.0.2/32"], "action": "allow"}]
    assert BlazeNativeEditorInput(expected_generation=1, expected_revision=0, entries=[entry]).entries == [entry]
    projection = public_wg_listeners([entry])
    assert projection == [{
        "name": "wg-native", "bind_host": "0.0.0.0", "port": 51821,
        "mtu": 1408, "peer_count": 1, "has_private_key": True,
        "amnezia": entry["protocol"]["amnezia"],
    }]
    for key in (entry["protocol"]["private_key"], entry["protocol"]["peers"][0]["public_key"]):
        assert key not in json.dumps(projection)
    assert editable_wg_listener(entry)
    assert public_wg_listeners([{**entry, "protocol": {**entry["protocol"], "peer_client_chain": "egress"}}]) == []


def test_wg_patch_preserves_all_existing_secret_and_peer_route_data():
    entry = sample(awg=True)
    entry["protocol"]["peers"].append({"public_key": "synthetic-second-peer", "allowed_ips": ["10.77.0.3/32"]})
    entry["rules"].append({"masks": ["10.77.0.3/32"], "action": "block"})
    source = deepcopy(entry)
    next_config = update_wg_listener(
        [entry], name="wg-native", bind_host="10.50.60.70", port=51822, mtu=1412, amnezia=None,
    )
    result = next_config[0]
    assert result["address"] == "10.50.60.70:51822"
    assert result["protocol"]["mtu"] == 1412
    assert "amnezia" not in result["protocol"]
    assert result["protocol"]["private_key"] == source["protocol"]["private_key"]
    assert result["protocol"]["peers"] == source["protocol"]["peers"]
    assert result["rules"] == source["rules"]
    assert entry == source
    obfs = {"version": "3.1", "s1": 16, "s2": 32, "h1": 1101, "h2": 1201, "h3": 1301, "h4": 1401}
    restored = update_wg_listener(next_config, name="wg-native", bind_host="10.50.60.70",
                                  port=51822, mtu=1412, amnezia=obfs)
    assert restored[0]["protocol"]["amnezia"] == obfs
    assert restored[0]["protocol"]["private_key"] == source["protocol"]["private_key"]


def test_wg_form_rejects_bad_keys_cidrs_awg_values_and_unmanaged_listener():
    valid = {"name": "wg-native", "bind_host": "0.0.0.0", "port": 51821, "private_key": keys()[0],
                 "address": "10.77.0.1/24", "peer_public_key": keys()[1], "peer_allowed_ip": "10.77.0.2/32",
                 "mtu": 1408, "amnezia": None}
    for field, invalid in (("name", "waylane-system"), ("bind_host", "example.org"),
                           ("port", 443), ("mtu", 100), ("private_key", "not-base64"),
                           ("peer_public_key", "REPLACE_WITH_PUBLIC_KEY"),
                           ("address", "10.77.0.300/24"), ("peer_allowed_ip", "10.77.0.2")):
        with pytest.raises((ValueError, TypeError)):
            new_wg_listener(**(valid | {field: invalid}))
    with pytest.raises(ValueError, match="distinct"):
        new_wg_listener(**(valid | {"amnezia": {
            "version": "3.1", "s1": 12, "s2": 24, "h1": 1, "h2": 1, "h3": 3, "h4": 4,
        }}))
    with pytest.raises(ValidationError):
        WireguardCreateInput(expected_revision=1, name="wg-native", bind_host="0.0.0.0",
                             port="51821", mtu=1408, private_key=keys()[0], address="10.77.0.1/24",
                             peer_public_key=keys()[1], peer_allowed_ip="10.77.0.2/32", amnezia=None)
    with pytest.raises(ValidationError):
        WireguardUpdateInput(expected_revision=1, bind_host="0.0.0.0", port=51821, mtu=1408,
                             amnezia=None, private_key="forbidden")
    with pytest.raises(ValidationError):
        AmneziaWGInput(version="3.1", s1=12, s2=24, h1="11", h2=22, h3=33, h4=44)
    with pytest.raises(ValueError, match="safe visual editor"):
        update_wg_listener([sample()], name="other", bind_host="0.0.0.0", port=51821,
                           mtu=1408, amnezia=None)


def test_saved_wg_editor_is_revisioned_encrypted_and_never_mutates_node(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def exercise():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'wg-editor.db'}")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with sessions() as db:
                saved = await modern_draft(db, "Native WireGuard visual editor")
                identifier = saved["id"]
                entry = sample(awg=True)
                new = await native_fields.add_saved_wireguard_listener(
                    db, identifier, 1, name=entry["name"], bind_host="0.0.0.0", port=51821,
                    private_key=entry["protocol"]["private_key"], address="10.77.0.1/24",
                    peer_public_key=entry["protocol"]["peers"][0]["public_key"],
                    peer_allowed_ip="10.77.0.2/32", mtu=1408,
                    amnezia=entry["protocol"]["amnezia"],
                )
                assert new["revision"] == 2
                first = await inbound_queries.list_saved_wireguard_editor(db, identifier)
                api = await list_saved_wireguard_listeners(UUID(identifier), db)
                assert api == first and first["items"][0]["peer_count"] == 1
                assert '"private_key":' not in json.dumps(first)
                assert entry["protocol"]["private_key"] not in json.dumps(first)
                with pytest.raises(application.SavedConfigurationError, match="changed"):
                    await native_fields.patch_saved_wireguard_listener(
                        db, identifier, 1, "wg-native", bind_host="0.0.0.0", port=51822,
                        mtu=1408, amnezia=None,
                    )
                patched = await native_fields.patch_saved_wireguard_listener(
                    db, identifier, 2, "wg-native", bind_host="0.0.0.0", port=51822,
                    mtu=1412, amnezia=None,
                )
                assert patched["revision"] == 3
                row = await repository.saved_row(db, identifier)
                assert entry["protocol"]["private_key"] not in row["encrypted_native_config"]
                stored = read_modern_entries(row["encrypted_native_config"])
                assert stored[0]["protocol"]["private_key"] == entry["protocol"]["private_key"]
                assert stored[0]["protocol"]["peers"] == entry["protocol"]["peers"]
                assert stored[0]["address"] == "0.0.0.0:51822"
                assert "amnezia" not in stored[0]["protocol"]
                assert (await db.execute(select(node_agent_blazecore_profiles))).all() == []
        finally:
            await engine.dispose()

    asyncio.run(exercise())


def test_first_peer_psk_is_optional_validated_and_hidden_in_saved_listener_projection():
    private, public = keys()
    psk = keys()[0]
    fields = {
        "name": "wg-psk", "bind_host": "127.0.0.1", "port": 51821,
        "private_key": private, "address": "10.77.0.1/24",
        "peer_public_key": public, "peer_allowed_ip": "10.77.0.2/32",
        "mtu": 1408, "amnezia": None,
    }
    original = new_wg_listener(**fields)
    assert "pre_shared_key" not in original["protocol"]["peers"][0]
    listener = new_wg_listener(**fields, peer_pre_shared_key=psk)
    assert listener["protocol"]["peers"][0]["pre_shared_key"] == psk
    assert BlazeNativeEditorInput(expected_generation=1, expected_revision=0,
                                  entries=[listener]).entries == [listener]
    visible = public_wg_listeners([listener])
    assert visible[0]["peer_count"] == 1
    assert psk not in json.dumps(visible)
    assert WireguardCreateInput(expected_revision=1, peer_pre_shared_key=psk,
                                **fields).peer_pre_shared_key == psk
    for bad in ("invalid", "REPLACE_WITH_PSK"):
        with pytest.raises(ValueError):
            new_wg_listener(**fields, peer_pre_shared_key=bad)
        with pytest.raises(ValidationError):
            WireguardCreateInput(expected_revision=1, peer_pre_shared_key=bad, **fields)
