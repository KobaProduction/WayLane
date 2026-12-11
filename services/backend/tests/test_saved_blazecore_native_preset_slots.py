"""One trusted preset field inventory and fail-closed native editing contract."""

import asyncio
import base64
import json
from copy import deepcopy
from uuid import uuid4

import pytest
from cryptography.fernet import Fernet
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.composable_presets import application as presets
from app.composable_presets.domain import CompositionError
from app.core_configs_catalog import application as cores, repository as saved_repository
from app.core_configs_catalog.egress import create_native_egress_group
from app.core_configs_catalog.preset_bindings import (
    attach,
    compiled_saved_entries,
    detach,
    list_saved_bindings,
)
from app.core_configs_catalog.preset_overlays import assert_preserved_binding_targets
from app.core_configs_catalog.preset_targets import public_native_preset_targets
from app.db.base import Base
from app.node_blazecore_native import decode_native_entries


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
        "pointer": "/0/protocol/password", "field": "proxy.password", "shape": "string",
        "path_name": None, "hop_index": None,
    }
    outgoing = {entry["pointer"]: entry for entry in slots[1]["slots"]}
    assert outgoing["/1/client_chains/0/chain/0/protocol/private_key"]["field"] == "wg.private_key"
    assert outgoing["/1/client_chains/0/chain/0/protocol/addresses/0"]["shape"] == "string"
    assert outgoing["/1/client_chains/0/chain/1/protocol/sni_hostname"]["field"] == "reality.sni"
    assert outgoing["/1/client_chains/0/chain/1/protocol/protocol/user_id"]["field"] == "reality.user_id"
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
    with pytest.raises(CompositionError, match="hop or peer moved"):
        assert_preserved_binding_targets(source, changed, bind)
    assert_preserved_binding_targets(source, deepcopy(source), bind)


def test_saved_native_hop_presets_compile_only_privately_and_survive_unrelated_edits(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def run():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'native-slots.db'}")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with sessions() as db:
                saved = await cores.create_saved_configuration(db, "Protected hops")
                identifier = saved["id"]
                created = await cores.add_saved_native_egress(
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
                raw = decode_native_entries(row["encrypted_native_config"])
                assert raw[0]["client_chains"][0]["chain"][0]["protocol"]["private_key"] == key(2)
                assert (await compiled_saved_entries(db, row))[0]["client_chains"][0]["chain"][0]["protocol"]["private_key"] == secret
                assert secret not in json.dumps(listing)
                assert secret not in str(added)
                assert secret not in row["encrypted_native_config"]

                # Independent local parameter patches may proceed without moving a binding.
                updated = await cores.patch_saved_native_egress_hop(
                    db, identifier, 3, group_name="vpn-egress", path_name="edge", hop_index=0,
                    changes={"mtu": 1300},
                )
                assert updated["revision"] == 4
                assert (await compiled_saved_entries(db, await saved_repository.saved_row(db, identifier)))[0]["client_chains"][0]["chain"][0]["protocol"]["private_key"] == secret

                # The preset would otherwise be retargeted to a different hop.
                for operation in (
                    cores.reorder_saved_native_egress_hop(db, identifier, 4,
                        group_name="vpn-egress", path_name="edge", from_index=0, to_index=1),
                    cores.remove_saved_native_egress_hop(db, identifier, 4,
                        group_name="vpn-egress", path_name="edge", hop_index=0),
                    cores.insert_saved_native_egress_hop(db, identifier, 4,
                        group_name="vpn-egress", path_name="edge", position=0, hop=wg_hop(9)),
                    cores.patch_saved_native_egress_hop(db, identifier, 4,
                        group_name="vpn-egress", path_name="edge", hop_index=0,
                        changes={"private_key": key(9)}),
                ):
                    with pytest.raises(cores.SavedConfigurationError, match="Protected preset target"):
                        await operation
                    await db.rollback()
                # Adding a new hop after the bound one preserves its identity.
                extended = await cores.insert_saved_native_egress_hop(
                    db, identifier, 4, group_name="vpn-egress", path_name="edge",
                    position=2, hop=wg_hop(8),
                )
                assert extended["revision"] == 5
                compiled = await compiled_saved_entries(db, await saved_repository.saved_row(db, identifier))
                assert compiled[0]["client_chains"][0]["chain"][0]["protocol"]["private_key"] == secret
                assert len(compiled[0]["client_chains"][0]["chain"]) == 3
                detached = await detach(db, identifier, 5, block["id"])
                assert detached["revision"] == 6
                reordered = await cores.reorder_saved_native_egress_hop(
                    db, identifier, 6, group_name="vpn-egress", path_name="edge",
                    from_index=0, to_index=1,
                )
                assert reordered["revision"] == 7
                assert await saved_repository.list_assignments(db, identifier) == []
        finally:
            await engine.dispose()

    asyncio.run(run())
