"""One trusted preset field inventory and fail-closed native editing contract."""

import asyncio
import base64
import json
from copy import deepcopy
from uuid import uuid4

import pytest
from cryptography.fernet import Fernet
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.composable_presets import adapters as presets
from app.composable_presets.domain import CompositionError
from app.core_catalog_bindings.adapters import attach, detach, list_saved_bindings, preview_attach
from app.core_configs_catalog.adapters import editor as cores, repository as saved_repository
from app.core_configs_catalog.adapters.preset_bindings import compiled_saved_entries
from app.core_configs_catalog.adapters.preset_overlays import assert_preserved_binding_targets
from app.core_configs_catalog.domain.egress import create_native_egress_group
from app.core_configs_catalog.domain.preset_targets import public_native_preset_targets
from app.core_configs_catalog.domain.wireguard import change_wg_peer, new_wg_listener
from app.core_editor_draft import adapters as draft_editor
from app.db.base import Base
from app.routers import core_catalog_fields_http as native_fields
from tests.core_editor_fixtures import modern_draft, read_modern_entries


def key(n: int) -> str:
    return base64.b64encode(bytes([n]) * 32).decode()


def wg_hop(n: int = 2) -> dict:
    return {"protocol": "wireguard", "endpoint": "vpn.example.org:51820",
            "private_key": key(n), "peer_public_key": key(n + 10),
            "address": "10.77.0.2/32", "allowed_ip": "0.0.0.0/0",
            "mtu": 1408, "keepalive": 25, "amnezia": None}


def reality_hop() -> dict:
    return {"protocol": "reality", "endpoint": "edge.example.org:443",
            "public_key": base64.urlsafe_b64encode(bytes([6]) * 32).decode().rstrip("="),
            "sni": "edge.example.org", "user_id": str(uuid4())}


def local_proxy() -> dict:
    return {"name": "office-proxy", "address": "127.0.0.1:31678", "transport": "tcp",
            "protocol": {"type": "socks", "username": "synthetic-user", "password": "synthetic-secret"},
            "rules": [{"conditions": {"any_destination": True}, "action": "allow",
                       "client_chain": {"protocol": {"type": "direct"}}}]}


def test_native_preset_field_inventory_only_contains_existing_supported_field_shapes():
    groups = create_native_egress_group([], name="vpn-egress", path_name="edge", hops=[wg_hop(), reality_hop()])
    slots = public_native_preset_targets([local_proxy(), *groups])
    assert [(item["kind"], item["index"], item["name"]) for item in slots] == [
        ("listener", 0, "office-proxy"), ("egress", 1, "vpn-egress"),
    ]
    inbound = {entry["field"]: entry for entry in slots[0]["slots"]}
    assert inbound["proxy.password"] == {
        "pointer": "/inbounds/office-proxy/protocol/password", "field": "proxy.password", "shape": "string",
        "path_name": None, "hop_index": None,
    }
    outgoing = {entry["pointer"]: entry for entry in slots[1]["slots"]}
    assert outgoing["/groups/vpn-egress/client_chains/0/chain/0/protocol/private_key"]["field"] == "wg.private_key"
    assert outgoing["/groups/vpn-egress/client_chains/0/chain/0/protocol/addresses/0"]["shape"] == "string"
    assert outgoing["/groups/vpn-egress/client_chains/0/chain/1/protocol/sni_hostname"]["field"] == "reality.sni"
    assert outgoing["/groups/vpn-egress/client_chains/0/chain/1/protocol/protocol/user_id"]["field"] == "reality.user_id"
    assert not any("pre_shared_key" in slot["pointer"] for slot in slots[1]["slots"])
    payload = json.dumps(slots)
    for private in ("synthetic-secret", "synthetic-user", key(2), key(12), "vpn.example.org:51820"):
        assert private not in payload
    # An existing optional PSK can be bound; an absent field is never invented.
    with_psk = deepcopy(groups)
    with_psk[0]["client_chains"][0]["chain"][0]["protocol"]["pre_shared_key"] = key(8)
    expanded = public_native_preset_targets(with_psk)
    assert any(slot["pointer"].endswith("/pre_shared_key") for slot in expanded[0]["slots"])
    assert key(8) not in json.dumps(expanded)


def test_native_presets_reject_peer_reordering_even_with_identical_allowed_ip():
    source = [{"name": "wg-inbound", "protocol": {"type": "wireguard", "peers": [
        {"public_key": key(3), "allowed_ips": ["10.0.0.0/24"]},
        {"public_key": key(4), "allowed_ips": ["10.0.0.0/24"]},
    ]}}]
    bind = [{"insertion_mode": "replace", "target_pointer": "/0/protocol/peers/0/allowed_ips/0"}]
    changed = deepcopy(source)
    changed[0]["protocol"]["peers"].reverse()
    with pytest.raises(CompositionError, match="entry moved or changed|hop or peer moved"):
        assert_preserved_binding_targets(source, changed, bind)
    assert_preserved_binding_targets(source, deepcopy(source), bind)




def test_wg_library_block_binds_only_to_its_saved_peer_without_leaking_keys(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def run():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'wg-peer-preset.db'}")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with sessions() as db:
                saved = await modern_draft(db, "Reusable WireGuard peer")
                identifier = saved["id"]
                first = new_wg_listener(
                    name="wg-native", bind_host="0.0.0.0", port=51821, private_key=key(1),
                    address="10.77.0.1/24", peer_public_key=key(2), peer_allowed_ip="10.77.0.2/32",
                    peer_pre_shared_key=key(3), mtu=1408, amnezia=None,
                )
                entries = change_wg_peer([first], name="wg-native", index=None,
                                         allowed_ip="10.77.0.3/32", public_key=key(4),
                                         pre_shared_key=key(5))
                created = await native_fields.append_saved_native_entries(db, identifier, 1, [*entries, local_proxy()])
                assert created["revision"] == 2
                secret = key(9)
                block = await presets.create_block(db, engine="wg", kind="wg.psk",
                                                   name="Shared tunnel PSK", document=secret)
                listing = await list_saved_bindings(db, identifier)
                candidate = next(item for item in listing["candidates"] if item["id"] == block["id"])
                assert candidate["overlay_compatible"] and not candidate["compatible"]
                listener = listing["targets"][0]
                peers = [slot for slot in listener["slots"] if slot.get("peer_index") is not None]
                assert [(slot["peer_index"], slot["field"]) for slot in peers] == [
                    (0, "wg.peer_public_key"), (0, "wg.pre_shared_key"), (0, "wg.allowed_ip"),
                    (1, "wg.peer_public_key"), (1, "wg.pre_shared_key"), (1, "wg.allowed_ip"),
                ]
                pointer = next(slot["pointer"] for slot in peers if slot["peer_index"] == 1
                               and slot["field"] == "wg.pre_shared_key")
                with pytest.raises(ValueError, match="incompatible"):
                    await preview_attach(db, identifier, 2, block["id"], 1, insertion_mode="replace",
                                         target_pointer="/1/protocol/password")
                public = await preview_attach(db, identifier, 2, block["id"], 1,
                                              insertion_mode="replace", target_pointer=pointer)
                assert public["target_pointer"] == pointer and public["requires_manual_node_apply"]
                assert secret not in json.dumps(listing) and secret not in json.dumps(public)
                bound = await attach(db, identifier, 2, block["id"], 1, pin=False,
                                     insertion_mode="replace", target_pointer=pointer)
                assert bound["core_revision"] == 3
                row = await saved_repository.saved_row(db, identifier)
                assert secret not in row["encrypted_native_config"]
                original = read_modern_entries(row["encrypted_native_config"])
                assert original[0]["protocol"]["peers"][1]["pre_shared_key"] == key(5)
                compiled = await compiled_saved_entries(db, row, document_v1=True)
                assert compiled[0]["protocol"]["peers"][0]["pre_shared_key"] == key(3)
                assert compiled[0]["protocol"]["peers"][1]["pre_shared_key"] == secret
                # Changing an unrelated peer subnet preserves the binding and native routing.
                changed = await native_fields.save_saved_wireguard_peer(db, identifier, 3, "wg-native",
                      index=1, allowed_ip="10.77.0.4/32")
                assert changed["revision"] == 4
                assert (await compiled_saved_entries(db, await saved_repository.saved_row(db, identifier), document_v1=True))[0][
                    "protocol"]["peers"][1]["pre_shared_key"] == secret
                # Removing peer 0 would reindex the protected peer; reject in the shared preview too.
                with pytest.raises(cores.SavedConfigurationError, match="Protected preset target"):
                    await draft_editor.preview_saved_editor_document(
                        db, identifier, 4, inbound_changes=[{
                            "operation": "wireguard_peer_remove", "name": "wg-native", "index": 0,
                        }],
                    )
                # The old peer mutation path enforces the same binding invariant.
                with pytest.raises(cores.SavedConfigurationError, match="Protected preset target"):
                    await native_fields.delete_saved_wireguard_peer(db, identifier, 4, "wg-native", 0)
                await db.rollback()
                assert (await saved_repository.saved_row(db, identifier))["revision"] == 4
                assert await saved_repository.list_assignments(db, identifier) == []
        finally:
            await engine.dispose()

    asyncio.run(run())


def test_saved_native_hop_presets_compile_only_privately_and_survive_unrelated_edits(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def run():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'native-slots.db'}")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with sessions() as db:
                saved = await modern_draft(db, "Protected hops")
                identifier = saved["id"]
                created = await native_fields.add_saved_native_egress(
                    db, identifier, 1, name="vpn-egress", path_name="edge",
                    hops=[wg_hop(), reality_hop()],
                )
                assert created["revision"] == 2
                secret = key(7)
                block = await presets.create_block(db, engine="blazecore", kind="secret-field",
                                                   name="Shared tunnel key", document=secret)
                listing = await list_saved_bindings(db, identifier)
                candidate = next(item for item in listing["candidates"] if item["id"] == block["id"])
                assert candidate["value_shape"] == "string"
                target = listing["targets"][0]
                pointer = next(slot["pointer"] for slot in target["slots"]
                               if slot["field"] == "wg.private_key")
                added = await attach(db, identifier, 2, block["id"], 1, pin=False,
                                     insertion_mode="replace", target_pointer=pointer)
                assert added["core_revision"] == 3
                row = await saved_repository.saved_row(db, identifier)
                raw = read_modern_entries(row["encrypted_native_config"])
                assert raw[0]["client_chains"][0]["chain"][0]["protocol"]["private_key"] == key(2)
                assert (await compiled_saved_entries(db, row, document_v1=True))[0]["client_chains"][0]["chain"][0]["protocol"]["private_key"] == secret
                assert secret not in json.dumps(listing)
                assert secret not in str(added)
                assert secret not in row["encrypted_native_config"]

                # Independent local parameter patches may proceed without moving a binding.
                updated = await native_fields.patch_saved_native_egress_hop(
                    db, identifier, 3, group_name="vpn-egress", path_name="edge", hop_index=0,
                    changes={"mtu": 1300},
                )
                assert updated["revision"] == 4
                assert (await compiled_saved_entries(db, await saved_repository.saved_row(db, identifier), document_v1=True))[0]["client_chains"][0]["chain"][0]["protocol"]["private_key"] == secret

                # The shared Draft preview enforces the same protected-hop identity invariant.
                with pytest.raises(cores.SavedConfigurationError, match="Protected preset target"):
                    await draft_editor.preview_saved_editor_document(
                        db, identifier, 4, egress_changes=[{
                            "operation": "egress_hop_reorder", "group_name": "vpn-egress",
                            "path_name": "edge", "from_index": 0, "to_index": 1,
                        }],
                    )
                # The preset would otherwise be retargeted to a different hop.
                for operation in (
                    native_fields.reorder_saved_native_egress_hop(db, identifier, 4,
                        group_name="vpn-egress", path_name="edge", from_index=0, to_index=1),
                    native_fields.remove_saved_native_egress_hop(db, identifier, 4,
                        group_name="vpn-egress", path_name="edge", hop_index=0),
                    native_fields.insert_saved_native_egress_hop(db, identifier, 4,
                        group_name="vpn-egress", path_name="edge", position=0, hop=wg_hop(9)),
                    native_fields.patch_saved_native_egress_hop(db, identifier, 4,
                        group_name="vpn-egress", path_name="edge", hop_index=0,
                        changes={"private_key": key(9)}),
                ):
                    with pytest.raises(cores.SavedConfigurationError, match="Protected preset target"):
                        await operation
                    await db.rollback()
                # Adding a new hop after the bound one preserves its identity.
                extended = await native_fields.insert_saved_native_egress_hop(
                    db, identifier, 4, group_name="vpn-egress", path_name="edge",
                    position=2, hop=wg_hop(8),
                )
                assert extended["revision"] == 5
                compiled = await compiled_saved_entries(db, await saved_repository.saved_row(db, identifier), document_v1=True)
                assert compiled[0]["client_chains"][0]["chain"][0]["protocol"]["private_key"] == secret
                assert len(compiled[0]["client_chains"][0]["chain"]) == 3
                detached = await detach(db, identifier, 5, block["id"])
                assert detached["revision"] == 6
                reordered = await native_fields.reorder_saved_native_egress_hop(
                    db, identifier, 6, group_name="vpn-egress", path_name="edge",
                    from_index=0, to_index=1,
                )
                assert reordered["revision"] == 7
                assert await saved_repository.list_assignments(db, identifier) == []
        finally:
            await engine.dispose()

    asyncio.run(run())
