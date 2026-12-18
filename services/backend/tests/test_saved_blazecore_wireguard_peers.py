"""Protected multi-peer WireGuard authoring does not widen custom routing policies."""

import asyncio
import base64
import os
from copy import deepcopy

import pytest
from cryptography.fernet import Fernet
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core_configs_catalog.adapters import editor as application, inbound_queries, repository
from app.core_configs_catalog.domain.wireguard import (
    change_wg_peer,
    editable_wg_peers,
    new_wg_listener,
    public_wg_peers,
    remove_wg_peer,
)
from app.db.base import Base
from app.routers import core_catalog_fields_http as native_fields
from app.routers.saved_core_configs import WireguardPeerAddInput, WireguardPeerEditInput
from tests.core_editor_fixtures import modern_draft, read_modern_entries


def key() -> str:
    return base64.b64encode(os.urandom(32)).decode()


def sample() -> dict:
    return new_wg_listener(
        name="wg-native", bind_host="0.0.0.0", port=51821, private_key=key(),
        address="10.77.0.1/24", peer_public_key=key(), peer_allowed_ip="10.77.0.2/32",
        mtu=1408, amnezia=None,
    )


def test_peer_create_update_remove_keeps_original_secrets_and_mask_policy():
    entry = sample()
    entry["rules"][0]["client_chain"] = "reality-egress"
    entry["protocol"]["peers"][0]["pre_shared_key"] = "synthetic-private-psk"
    original = deepcopy(entry)
    second_key = key()
    assert editable_wg_peers(entry)
    new = change_wg_peer([entry], name="wg-native", index=None,
                         allowed_ip="10.77.0.3/32", public_key=second_key)
    assert original == entry
    assert new[0]["protocol"]["peers"] == [
        entry["protocol"]["peers"][0],
        {"public_key": second_key, "allowed_ips": ["10.77.0.3/32"]},
    ]
    assert new[0]["rules"] == [{
        "masks": ["10.77.0.2/32", "10.77.0.3/32"], "action": "allow",
        "client_chain": "reality-egress",
    }]
    visible = public_wg_peers(new, "wg-native")
    assert visible == {"name": "wg-native", "editable": True, "peer_count": 2,
                       "peers": [{"index": 0, "allowed_ip": "10.77.0.2/32", "has_pre_shared_key": True},
                                 {"index": 1, "allowed_ip": "10.77.0.3/32", "has_pre_shared_key": False}]}
    assert original["protocol"]["private_key"] not in str(visible)
    assert second_key not in str(visible)
    assert "synthetic-private-psk" not in str(visible)
    edited = change_wg_peer(new, name="wg-native", index=1, allowed_ip="10.77.0.4/32")
    assert edited[0]["protocol"]["peers"][0] == entry["protocol"]["peers"][0]
    assert edited[0]["protocol"]["peers"][1]["public_key"] == second_key
    assert edited[0]["rules"][0]["masks"] == ["10.77.0.2/32", "10.77.0.4/32"]
    after_delete = remove_wg_peer(edited, name="wg-native", index=0)
    assert after_delete[0]["protocol"]["peers"] == [{"public_key": second_key, "allowed_ips": ["10.77.0.4/32"]}]
    assert after_delete[0]["rules"][0]["masks"] == ["10.77.0.4/32"]
    with pytest.raises(ValueError, match="at least one"):
        remove_wg_peer(after_delete, name="wg-native", index=0)


def test_peer_modifications_reject_duplicate_keys_overlap_and_custom_rules():
    entry = sample()
    old_key = entry["protocol"]["peers"][0]["public_key"]
    with pytest.raises(ValueError, match="already configured"):
        change_wg_peer([entry], name="wg-native", index=None,
                       allowed_ip="10.77.0.3/32", public_key=old_key)
    with pytest.raises(ValueError, match="overlaps"):
        change_wg_peer([entry], name="wg-native", index=None,
                       allowed_ip="10.77.0.0/24", public_key=key())
    for invalid in ["10.77.0.3/24", "10.77.0.300/32", "bad-ip", "2001:db8::1/128"]:
        with pytest.raises(ValueError):
            change_wg_peer([entry], name="wg-native", index=None,
                           allowed_ip=invalid, public_key=key())
    for invalid_index in [-1, 1, True]:
        with pytest.raises(ValueError):
            change_wg_peer([entry], name="wg-native", index=invalid_index,
                           allowed_ip="10.77.0.4/32")
    with pytest.raises(ValueError, match="cannot replace"):
        change_wg_peer([entry], name="wg-native", index=0,
                       allowed_ip="10.77.0.4/32", public_key=key())
    custom = deepcopy(entry)
    custom["rules"].append({"conditions": {"any_destination": True}, "action": "block"})
    assert not editable_wg_peers(custom)
    assert public_wg_peers([custom], "wg-native")["peers"] == []
    with pytest.raises(ValueError, match="Native JSON"):
        change_wg_peer([custom], name="wg-native", index=None,
                       allowed_ip="10.77.0.4/32", public_key=key())
    with pytest.raises(ValueError, match="Native JSON"):
        remove_wg_peer([custom], name="wg-native", index=0)
    # No cryptographic material may be accepted when patching an existing peer.
    with pytest.raises(ValidationError):
        WireguardPeerEditInput(expected_revision=1, allowed_ip="10.77.0.4/32",
                               public_key=key())
    with pytest.raises(ValidationError):
        WireguardPeerAddInput(expected_revision=1, allowed_ip="10.77.0.4/32", public_key="example")


def test_peer_catalog_persists_encrypted_revisioned_drafts_without_node_changes(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def exercise():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'peer.db'}")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with sessions() as db:
                saved = await modern_draft(db, "Multi-peer WG")
                listener = sample()
                document_id = saved["id"]
                added = await native_fields.append_saved_native_entries(db, document_id, 1, [listener])
                assert added["revision"] == 2
                peer2 = key()
                revised = await native_fields.save_saved_wireguard_peer(
                    db, document_id, 2, "wg-native", index=None,
                    allowed_ip="10.77.0.3/32", public_key=peer2,
                )
                assert revised["revision"] == 3
                with pytest.raises(application.SavedConfigurationError, match="changed"):
                    await native_fields.save_saved_wireguard_peer(db, document_id, 2, "wg-native",
                        index=0, allowed_ip="10.77.0.8/32")
                metadata = await inbound_queries.list_saved_wireguard_peers(db, document_id, "wg-native")
                assert metadata["revision"] == 3 and metadata["peer_count"] == 2
                assert [peer["preset_fields"] for peer in metadata["peers"]] == [
                    ["wg.peer_public_key"], ["wg.peer_public_key"],
                ]
                assert peer2 not in str(metadata)
                changed = await native_fields.save_saved_wireguard_peer(
                    db, document_id, 3, "wg-native", index=1, allowed_ip="10.77.0.9/32",
                )
                assert changed["revision"] == 4
                removed = await native_fields.delete_saved_wireguard_peer(db, document_id, 4, "wg-native", 0)
                assert removed["revision"] == 5
                row = await repository.saved_row(db, document_id)
                assert peer2 not in row["encrypted_native_config"]
                entries = read_modern_entries(row["encrypted_native_config"])
                assert len(entries[0]["protocol"]["peers"]) == 1
                assert entries[0]["protocol"]["peers"][0]["public_key"] == peer2
                assert entries[0]["rules"] == [{"masks": ["10.77.0.9/32"], "action": "allow"}]
                assert (await repository.list_assignments(db, document_id)) == []
        finally:
            await engine.dispose()

    asyncio.run(exercise())


def test_peer_pre_shared_key_add_rotate_and_clear_preserves_routes():
    listener = sample()
    second_key, original_psk, rotated_psk = key(), key(), key()
    with_psk = change_wg_peer([listener], name="wg-native", index=None,
                              allowed_ip="10.77.0.3/32", public_key=second_key,
                              pre_shared_key=original_psk)
    assert len(listener["protocol"]["peers"]) == 1
    assert with_psk[0]["protocol"]["peers"][1]["pre_shared_key"] == original_psk
    visible = public_wg_peers(with_psk, "wg-native")
    assert visible["peers"][1]["has_pre_shared_key"] is True
    assert original_psk not in str(visible)

    cidr_change = change_wg_peer(with_psk, name="wg-native", index=1, allowed_ip="10.77.0.4/32")
    assert cidr_change[0]["protocol"]["peers"][1]["pre_shared_key"] == original_psk
    rotated = change_wg_peer(cidr_change, name="wg-native", index=1,
                             allowed_ip="10.77.0.4/32", pre_shared_key=rotated_psk)
    assert rotated[0]["protocol"]["peers"][1]["pre_shared_key"] == rotated_psk
    assert rotated[0]["rules"] == cidr_change[0]["rules"]
    assert rotated[0]["protocol"]["peers"][0] == listener["protocol"]["peers"][0]

    cleared = change_wg_peer(rotated, name="wg-native", index=1,
                             allowed_ip="10.77.0.4/32", clear_pre_shared_key=True)
    assert "pre_shared_key" not in cleared[0]["protocol"]["peers"][1]
    assert cleared[0]["rules"] == rotated[0]["rules"]
    assert public_wg_peers(cleared, "wg-native")["peers"][1]["has_pre_shared_key"] is False
    assert rotated[0]["protocol"]["peers"][1]["pre_shared_key"] == rotated_psk

    with pytest.raises(ValueError, match="replace and clear"):
        change_wg_peer(rotated, name="wg-native", index=1, allowed_ip="10.77.0.4/32",
                       pre_shared_key=rotated_psk, clear_pre_shared_key=True)
    with pytest.raises(ValueError, match="no preshared key to clear"):
        change_wg_peer([listener], name="wg-native", index=None,
                       allowed_ip="10.77.0.3/32", public_key=key(), clear_pre_shared_key=True)
    with pytest.raises(ValueError):
        change_wg_peer(rotated, name="wg-native", index=1,
                       allowed_ip="10.77.0.4/32", pre_shared_key="invalid")
    with pytest.raises(ValidationError):
        WireguardPeerAddInput(expected_revision=1, public_key=key(),
                              allowed_ip="10.77.0.5/32", pre_shared_key="invalid")
    with pytest.raises(ValidationError):
        WireguardPeerEditInput(expected_revision=1, allowed_ip="10.77.0.4/32",
                               clear_pre_shared_key="yes")


def test_peer_psk_persists_encrypted_and_is_absent_from_public_inventory(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def exercise():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'peer-psk.db'}")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with sessions() as db:
                saved = await modern_draft(db, "PSK rotation test")
                identifier = saved["id"]
                await native_fields.append_saved_native_entries(db, identifier, 1, [sample()])
                original_psk, rotated_psk, peer_key = key(), key(), key()
                await native_fields.save_saved_wireguard_peer(db, identifier, 2, "wg-native", index=None,
                    allowed_ip="10.77.0.3/32", public_key=peer_key, pre_shared_key=original_psk)
                changed = await native_fields.save_saved_wireguard_peer(db, identifier, 3,
                    "wg-native", index=1, allowed_ip="10.77.0.3/32", pre_shared_key=rotated_psk)
                assert changed["revision"] == 4
                with pytest.raises(application.SavedConfigurationError, match="changed"):
                    await native_fields.save_saved_wireguard_peer(db, identifier, 3,
                        "wg-native", index=1, allowed_ip="10.77.0.3/32", clear_pre_shared_key=True)
                public = await inbound_queries.list_saved_wireguard_peers(db, identifier, "wg-native")
                assert public["peers"][1]["has_pre_shared_key"] is True
                assert public["peers"][0]["preset_fields"] == ["wg.peer_public_key"]
                assert public["peers"][1]["preset_fields"] == ["wg.peer_public_key", "wg.pre_shared_key"]
                assert original_psk not in str(public) and rotated_psk not in str(public)
                row = await repository.saved_row(db, identifier)
                assert original_psk not in row["encrypted_native_config"]
                assert rotated_psk not in row["encrypted_native_config"]
                entries = read_modern_entries(row["encrypted_native_config"])
                assert entries[0]["protocol"]["peers"][1]["pre_shared_key"] == rotated_psk
                cleared = await native_fields.save_saved_wireguard_peer(db, identifier, 4,
                    "wg-native", index=1, allowed_ip="10.77.0.3/32", clear_pre_shared_key=True)
                assert cleared["revision"] == 5
                row = await repository.saved_row(db, identifier)
                entries = read_modern_entries(row["encrypted_native_config"])
                assert "pre_shared_key" not in entries[0]["protocol"]["peers"][1]
                assert entries[0]["rules"][0]["masks"] == ["10.77.0.2/32", "10.77.0.3/32"]
                assert (await repository.list_assignments(db, identifier)) == []
        finally:
            await engine.dispose()

    asyncio.run(exercise())
