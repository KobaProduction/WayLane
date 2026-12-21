"""Visual native WG/AWG/REALITY egress authoring preserves policy and sealed credentials."""

import asyncio
import base64
import os
from copy import deepcopy
from uuid import uuid4

import pytest
from cryptography.fernet import Fernet
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.blazecore_native_gate.adapters.document import BlazeNativeEditorInput
from app.core_configs_catalog.adapters import editor as application, repository
from app.core_configs_catalog.domain import public_native_routes
from app.core_configs_catalog.domain.egress import (
    append_native_egress_path,
    change_native_egress_hop_endpoint,
    create_native_egress_group,
    insert_native_egress_hop,
    native_egress_path,
    patch_native_egress_hop,
    remove_native_egress_hop,
    remove_native_egress_path,
    reorder_native_egress_hop,
)
from app.core_editor_draft import adapters as draft_editor
from app.db.base import Base
from app.routers import core_catalog_fields_http as native_fields
from app.routers.saved_core_configs import (
    EditorDocumentInput,
    NativeEgressEndpointInput,
    NativeEgressHopInsertInput,
    NativeEgressHopPatchInput,
    NativeHopOrderInput,
    NewNativeGroupInput,
    NewNativePathInput,
    _editor_egress_change_payload,
)
from tests.core_editor_fixtures import modern_draft, read_modern_entries


def wg_hop(*, endpoint="vpn.example.org:51820", awg=False):
    return {
        "protocol": "wireguard", "endpoint": endpoint,
        "private_key": base64.b64encode(os.urandom(32)).decode(),
        "peer_public_key": base64.b64encode(os.urandom(32)).decode(),
        "address": "10.77.0.2/32", "allowed_ip": "0.0.0.0/0", "mtu": 1408,
        "keepalive": 25,
        "amnezia": ({"version": "3.1", "s1": 12, "s2": 24,
                    "h1": 101, "h2": 201, "h3": 301, "h4": 401} if awg else None),
    }


def reality_hop(*, endpoint="edge.example.org:443"):
    return {
        "protocol": "reality", "endpoint": endpoint,
        "public_key": base64.urlsafe_b64encode(os.urandom(32)).decode().rstrip("="),
        "sni": "edge.example.org", "user_id": str(uuid4()),
    }


def test_egress_graph_keeps_real_order_of_wireguard_and_reality_hops():
    wg, reality = wg_hop(), reality_hop()
    generated = native_egress_path("edge-wg", [wg, reality])
    assert generated["chain"][0]["name"] == "edge-wg"
    assert "name" not in generated["chain"][1]
    assert generated["chain"][0]["protocol"]["type"] == "wireguard"
    assert "amnezia" not in generated["chain"][0]["protocol"]
    assert generated["chain"][0]["protocol"]["private_key"] == wg["private_key"]
    assert generated["chain"][1]["protocol"]["protocol"]["type"] == "vless"
    assert generated["chain"][1]["protocol"]["sni_hostname"] == reality["sni"]
    assert generated["chain"][1]["protocol"]["protocol"]["user_id"] == reality["user_id"]
    entries = create_native_egress_group([], name="vpn-egress", path_name="edge-wg", hops=[wg, reality])
    assert BlazeNativeEditorInput(expected_generation=1, expected_revision=0, entries=entries).entries == entries
    overview = public_native_routes(entries)
    assert overview["groups"][0]["paths"] == [{
        "member": "edge-wg", "hops": [["wireguard"], ["reality", "vless"]],
    }]
    for secret in (wg["private_key"], wg["peer_public_key"], reality["public_key"], reality["user_id"]):
        assert secret not in str(overview)


def test_egress_projection_exposes_only_validated_amnezia_settings():
    awg = create_native_egress_group([], name="obfuscated", path_name="awg-edge",
                                     hops=[wg_hop(awg=True)])
    protocol = awg[0]["client_chains"][0]["chain"][0]["protocol"]
    assert protocol["amnezia"]["version"] == "3.1"
    path = public_native_routes(awg)["groups"][0]["paths"][0]
    assert path["amnezia"] == {"0": protocol["amnezia"]}
    assert protocol["private_key"] not in str(path)
    protocol["amnezia"]["unexpected"] = protocol["private_key"]
    assert "amnezia" not in public_native_routes(awg)["groups"][0]["paths"][0]


def test_egress_append_remove_preserves_other_paths_and_selector_default():
    first = reality_hop()
    src = create_native_egress_group([], name="vpn-egress", path_name="edge-a", hops=[first])
    second = wg_hop()
    merged = append_native_egress_path(src, group_name="vpn-egress", path_name="edge-b", hops=[second])
    assert src[0]["client_chains"] == [native_egress_path("edge-a", [first])]
    assert len(merged[0]["client_chains"]) == 2
    assert merged[0]["client_chains"][0] == src[0]["client_chains"][0]
    with pytest.raises(ValueError, match="already exists"):
        append_native_egress_path(merged, group_name="vpn-egress", path_name="edge-b", hops=[second])
    selected = deepcopy(merged)
    selected[0]["type"] = "selector"
    selected[0]["default"] = "edge-a"
    with pytest.raises(ValueError, match="another default"):
        remove_native_egress_path(selected, group_name="vpn-egress", path_name="edge-a")
    result = remove_native_egress_path(selected, group_name="vpn-egress", path_name="edge-b")
    assert len(result[0]["client_chains"]) == 1
    assert result[0]["default"] == "edge-a"
    assert result[0]["client_chains"][0] == src[0]["client_chains"][0]
    with pytest.raises(ValueError, match="at least one"):
        remove_native_egress_path(result, group_name="vpn-egress", path_name="edge-a")
    assert len(selected[0]["client_chains"]) == 2


def test_egress_rejects_bad_keys_cidr_endpoint_protocol_and_incomplete_body():
    source = wg_hop()
    for field, value in [("private_key", "REPLACE_WITH_KEY"),
                         ("peer_public_key", "not-base64"),
                         ("endpoint", "http://example.org:443"),
                         ("address", "10.77.0.2"),
                         ("allowed_ip", "10.77.0.2/24"),
                         ("mtu", 100), ("keepalive", 601)]:
        with pytest.raises((ValueError, TypeError)):
            native_egress_path("edge", [{**source, field: value}])
    with pytest.raises(ValueError, match="not supported"):
        native_egress_path("edge", [{**source, "protocol": "vless"}])
    with pytest.raises(ValueError, match="1–3"):
        native_egress_path("edge", [source] * 4)
    with pytest.raises(ValidationError):
        NewNativeGroupInput(expected_revision=1, name="egress", path_name="path", hops=[
            {**source, "unexpected_password": "synthetic"},
        ])
    with pytest.raises(ValidationError):
        NewNativePathInput(expected_revision="1", path_name="path", hops=[source])
    with pytest.raises(ValueError, match="UUID"):
        native_egress_path("edge", [{**reality_hop(), "user_id": "invalid"}])


def test_saved_egress_forms_revisioned_and_ciphertext_protected(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def exercise():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'egress.db'}")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with sessions() as db:
                saved = await modern_draft(db, "Native outbound catalog")
                identifier = saved["id"]
                initial = wg_hop()
                first = await native_fields.add_saved_native_egress(
                    db, identifier, 1, name="vpn-egress", path_name="wg-edge", hops=[initial])
                assert first["revision"] == 2
                with pytest.raises(application.SavedConfigurationError, match="changed"):
                    await native_fields.add_saved_native_egress_path(db, identifier, 1,
                        group_name="vpn-egress", path_name="reality-edge", hops=[reality_hop()])
                second = reality_hop()
                changed = await native_fields.add_saved_native_egress_path(db, identifier, 2,
                    group_name="vpn-egress", path_name="reality-edge", hops=[second])
                assert changed["revision"] == 3
                info = await application.list_saved_native_routes(db, identifier, document_v1=True)
                assert info["groups"][0]["paths"][0]["hops"] == [["wireguard"]]
                assert info["groups"][0]["paths"][1]["hops"] == [["reality", "vless"]]
                assert initial["private_key"] not in str(info)
                last = await native_fields.delete_saved_native_egress_path(db, identifier, 3,
                    group_name="vpn-egress", path_name="reality-edge")
                assert last["revision"] == 4
                row = await repository.saved_row(db, identifier)
                assert initial["private_key"] not in row["encrypted_native_config"]
                assert second["user_id"] not in row["encrypted_native_config"]
                persisted = read_modern_entries(row["encrypted_native_config"])
                assert len(persisted[0]["client_chains"]) == 1
                assert persisted[0]["client_chains"][0]["chain"][0]["protocol"]["private_key"] == initial["private_key"]
                assert await repository.list_assignments(db, identifier) == []
        finally:
            await engine.dispose()

    asyncio.run(exercise())


def test_wg_inbound_can_link_to_visual_reality_and_wireguard_egress_graphs():
    """Source graph is valid; this does not assert live Node packet delivery."""
    from app.core_configs_catalog.domain import linked_native_route
    from app.core_configs_catalog.domain.wireguard import new_wg_listener

    incoming = new_wg_listener(
        name="wg-inbound", bind_host="0.0.0.0", port=51821, private_key=wg_hop()["private_key"],
        address="10.77.0.1/24", peer_public_key=wg_hop()["peer_public_key"],
        peer_allowed_ip="10.77.0.2/32", mtu=1408, amnezia=None,
    )
    path_reality = reality_hop()
    entry_graph = create_native_egress_group(
        [incoming], name="reality-egress", path_name="edge-a", hops=[path_reality])
    entry_graph = create_native_egress_group(
        entry_graph, name="wireguard-egress", path_name="wg-edge", hops=[wg_hop()])
    reality_route = linked_native_route(entry_graph, "wg-inbound", "group", "reality-egress")
    network = public_native_routes(reality_route)
    assert network["inbounds"][0]["protocol"] == "wireguard"
    assert network["inbounds"][0]["group_name"] == "reality-egress"
    assert network["groups"][0]["paths"] == [{"member": "edge-a", "hops": [["reality", "vless"]]}]
    assert reality_route[0]["protocol"]["private_key"] == incoming["protocol"]["private_key"]
    assert reality_route[0]["rules"][0] == incoming["rules"][0]
    assert reality_route[0]["rules"][-1]["client_chain"] == "reality-egress"
    wireguard_route = linked_native_route(reality_route, "wg-inbound", "group", "wireguard-egress")
    assert public_native_routes(wireguard_route)["inbounds"][0]["group_name"] == "wireguard-egress"
    assert public_native_routes(wireguard_route)["groups"][1]["paths"][0]["hops"] == [["wireguard"]]
    assert BlazeNativeEditorInput(expected_generation=1, expected_revision=0, entries=wireguard_route).entries == wireguard_route
    assert entry_graph[0]["rules"] == incoming["rules"]


def test_egress_endpoint_patch_preserves_all_other_hops_and_hidden_credentials():
    first, second = wg_hop(), reality_hop()
    original = create_native_egress_group(
        [], name="private-egress", path_name="edge-primary", hops=[first, second],
    )
    changed = change_native_egress_hop_endpoint(
        original, group_name="private-egress", path_name="edge-primary",
        hop_index=1, endpoint="next.example.org:8443",
    )
    assert changed[0]["client_chains"][0]["chain"][1]["address"] == "next.example.org:8443"
    assert original[0]["client_chains"][0]["chain"][1]["address"] == second["endpoint"]
    assert changed[0]["client_chains"][0]["chain"][0] == original[0]["client_chains"][0]["chain"][0]
    changed[0]["client_chains"][0]["chain"][1]["address"] = second["endpoint"]
    assert changed == original
    assert public_native_routes(changed) == public_native_routes(original)

    for overrides in (
        {"group_name": "missing"}, {"path_name": "unknown"}, {"hop_index": 2},
        {"hop_index": -1}, {"endpoint": "https://next.example.org:443"},
        {"endpoint": "[:::]:443"},
    ):
        params = {"group_name": "private-egress", "path_name": "edge-primary",
                  "hop_index": 0, "endpoint": "edge.example.org:443"}
        params.update(overrides)
        with pytest.raises(ValueError):
            change_native_egress_hop_endpoint(original, **params)
    with pytest.raises(ValidationError):
        NativeEgressEndpointInput(expected_revision="2", endpoint="next.example.org:443")
    with pytest.raises(ValidationError):
        NativeEgressEndpointInput(expected_revision=2, endpoint="")


def test_saved_native_egress_endpoint_revision_protected_and_sealed(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def exercise():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'endpoint.db'}")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with sessions() as db:
                saved = await modern_draft(db, "Endpoint patch test")
                identifier = saved["id"]
                secret = wg_hop()
                first = await native_fields.add_saved_native_egress(
                    db, identifier, 1, name="private-egress", path_name="edge-a", hops=[secret],
                )
                assert first["revision"] == 2
                changed = await native_fields.patch_saved_native_egress_endpoint(
                    db, identifier, 2, group_name="private-egress", path_name="edge-a",
                    hop_index=0, endpoint="new.example.org:51820",
                )
                assert changed["revision"] == 3
                with pytest.raises(application.SavedConfigurationError, match="changed"):
                    await native_fields.patch_saved_native_egress_endpoint(
                        db, identifier, 2, group_name="private-egress", path_name="edge-a",
                        hop_index=0, endpoint="old.example.org:51820",
                    )
                row = await repository.saved_row(db, identifier)
                assert secret["private_key"] not in row["encrypted_native_config"]
                entries = read_modern_entries(row["encrypted_native_config"])
                assert entries[0]["client_chains"][0]["chain"][0]["address"] == "new.example.org:51820"
                assert entries[0]["client_chains"][0]["chain"][0]["protocol"]["private_key"] == secret["private_key"]
                assert await repository.list_assignments(db, identifier) == []
        finally:
            await engine.dispose()

    asyncio.run(exercise())


def test_native_egress_wireguard_uses_blazecore_pre_shared_key_contract():
    outbound = wg_hop()
    psk = base64.b64encode(os.urandom(32)).decode()
    typed = NewNativeGroupInput(expected_revision=1, name="egress", path_name="path",
                                hops=[{**outbound, "pre_shared_key": psk}])
    assert typed.hops[0].pre_shared_key == psk
    built = native_egress_path("path", [typed.hops[0].model_dump(mode="json")])
    assert built["chain"][0]["protocol"]["pre_shared_key"] == psk
    assert "preshared_key" not in built["chain"][0]["protocol"]
    group = create_native_egress_group([], name="vpn-egress", path_name="path",
                                       hops=[{**outbound, "pre_shared_key": psk}])
    assert psk not in str(public_native_routes(group))
    assert BlazeNativeEditorInput(expected_generation=1, expected_revision=0, entries=group).entries == group
    assert "pre_shared_key" not in native_egress_path("path", [outbound])["chain"][0]["protocol"]
    with pytest.raises(ValueError):
        native_egress_path("path", [{**outbound, "pre_shared_key": "invalid"}])
    with pytest.raises(ValidationError):
        NewNativePathInput(expected_revision=1, path_name="path",
                           hops=[{**outbound, "pre_shared_key": "invalid"}])
    with pytest.raises(ValueError, match="complete typed hop"):
        native_egress_path("path", [{**outbound, "preshared_key": psk}])


def test_egress_full_hop_patch_changes_selected_native_fields_only():
    wg, reality = wg_hop(awg=True), reality_hop()
    original = create_native_egress_group([], name="vpn-egress", path_name="edge", hops=[wg, reality])
    expected_other = deepcopy(original[0]["client_chains"][0]["chain"][1])
    change = {"endpoint": "new.example.org:51821", "tunnel_address": "10.77.0.3/32",
              "allowed_ip": "10.2.0.0/16", "mtu": 1280, "keepalive": 10}
    updated = patch_native_egress_hop(
        original, group_name="vpn-egress", path_name="edge", hop_index=0, changes=change,
    )
    assert original != updated
    assert original[0]["client_chains"][0]["chain"][0]["address"] == wg["endpoint"]
    result = updated[0]["client_chains"][0]["chain"][0]
    assert result["address"] == "new.example.org:51821"
    assert result["protocol"]["addresses"] == ["10.77.0.3/32"]
    assert result["protocol"]["allowed_ips"] == ["10.2.0.0/16"]
    assert result["protocol"]["mtu"] == 1280
    assert result["protocol"]["persistent_keepalive"] == 10
    assert result["protocol"]["private_key"] == wg["private_key"]
    assert result["protocol"]["public_key"] == wg["peer_public_key"]
    assert result["protocol"]["amnezia"] == original[0]["client_chains"][0]["chain"][0]["protocol"]["amnezia"]
    assert updated[0]["client_chains"][0]["chain"][1] == expected_other
    assert public_native_routes(updated) == public_native_routes(original)

    new_psk = base64.b64encode(os.urandom(32)).decode()
    with_psk = patch_native_egress_hop(updated, group_name="vpn-egress", path_name="edge",
                                      hop_index=0, changes={"pre_shared_key": new_psk})
    assert with_psk[0]["client_chains"][0]["chain"][0]["protocol"]["pre_shared_key"] == new_psk
    assert "pre_shared_key" not in result["protocol"]
    cleared = patch_native_egress_hop(with_psk, group_name="vpn-egress", path_name="edge",
                                      hop_index=0, changes={"clear_pre_shared_key": True})
    assert "pre_shared_key" not in cleared[0]["client_chains"][0]["chain"][0]["protocol"]
    assert cleared[0]["client_chains"][0]["chain"][0]["protocol"]["private_key"] == wg["private_key"]
    replacement_awg = {"version": "3.1", "s1": 8, "s2": 16,
                       "h1": 1001, "h2": 2001, "h3": 3001, "h4": 4001}
    replaced_awg = patch_native_egress_hop(updated, group_name="vpn-egress", path_name="edge",
                                          hop_index=0, changes={"amnezia": replacement_awg})
    assert replaced_awg[0]["client_chains"][0]["chain"][0]["protocol"]["amnezia"] == replacement_awg
    removed_awg = patch_native_egress_hop(replaced_awg, group_name="vpn-egress", path_name="edge",
                                         hop_index=0, changes={"clear_amnezia": True})
    assert "amnezia" not in removed_awg[0]["client_chains"][0]["chain"][0]["protocol"]
    assert "amnezia" in updated[0]["client_chains"][0]["chain"][0]["protocol"]

    next_user = str(uuid4())
    reality_changed = patch_native_egress_hop(updated, group_name="vpn-egress", path_name="edge",
        hop_index=1, changes={"sni": "next.example.org", "user_id": next_user})
    next_protocol = reality_changed[0]["client_chains"][0]["chain"][1]["protocol"]
    assert next_protocol["sni_hostname"] == "next.example.org"
    assert next_protocol["protocol"]["user_id"] == next_user
    assert next_protocol["public_key"] == expected_other["protocol"]["public_key"]
    assert reality_changed[0]["client_chains"][0]["chain"][0] == result


def test_egress_hop_patch_rejects_bad_fields_shape_and_revision_model():
    original = create_native_egress_group([], name="vpn-egress", path_name="edge", hops=[wg_hop(), reality_hop()])
    basic = {"group_name": "vpn-egress", "path_name": "edge", "hop_index": 0}
    for changes in (
        {}, {"endpoint": None}, {"endpoint": "http://wrong.example.org:443"},
        {"mtu": 200}, {"mtu": True}, {"tunnel_address": "10.77.0.2"},
        {"allowed_ip": "10.77.0.2/24"}, {"private_key": "invalid"},
        {"sni": "wrong.example.org"}, {"clear_pre_shared_key": False},
        {"clear_amnezia": False}, {"amnezia": {"version": "3.1", "s1": -1}},
        {"amnezia": {"version": "3.1"}, "clear_amnezia": True},
        {"pre_shared_key": base64.b64encode(os.urandom(32)).decode(), "clear_pre_shared_key": True},
    ):
        with pytest.raises((ValueError, TypeError)):
            patch_native_egress_hop(original, **basic, changes=changes)
    with pytest.raises(ValueError, match="incompatible"):
        patch_native_egress_hop(original, group_name="vpn-egress", path_name="edge",
                                hop_index=1, changes={"mtu": 1408})
    for overrides in ({"group_name": "unknown"}, {"path_name": "missing"}, {"hop_index": 9}):
        with pytest.raises(ValueError):
            patch_native_egress_hop(original, **(basic | overrides), changes={"mtu": 1300})
    nested = deepcopy(original)
    nested[0]["client_chains"][0]["chain"][0]["protocol"]["addresses"] = ["10.77.0.2/32", "10.77.0.3/32"]
    with pytest.raises(ValueError, match="Advanced JSON"):
        patch_native_egress_hop(nested, **basic, changes={"tunnel_address": "10.77.0.5/32"})
    with pytest.raises(ValidationError):
        NativeEgressHopPatchInput(expected_revision="3", mtu=1280)
    with pytest.raises(ValidationError):
        NativeEgressHopPatchInput(expected_revision=3, mtu="1280")
    with pytest.raises(ValidationError):
        NativeEgressHopPatchInput(expected_revision=3, arbitrary_private_value="secret")
    dto = NativeEgressHopPatchInput(expected_revision=3, mtu=1280)
    assert dto.model_dump(mode="json", exclude_unset=True, exclude={"expected_revision"}) == {"mtu": 1280}


def test_saved_egress_hop_patch_keeps_ciphertext_and_detects_conflicts(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def exercise():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'hop-patch.db'}")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with sessions() as db:
                saved = await modern_draft(db, "Write-only hop patches")
                identifier = saved["id"]
                first_secret = wg_hop()
                first = await native_fields.add_saved_native_egress(db, identifier, 1,
                    name="private-egress", path_name="path", hops=[first_secret, reality_hop()])
                assert first["revision"] == 2
                changed = await native_fields.patch_saved_native_egress_hop(db, identifier, 2,
                    group_name="private-egress", path_name="path", hop_index=0,
                    changes={"mtu": 1280, "endpoint": "proxy.example.org:8443"})
                assert changed["revision"] == 3
                with pytest.raises(application.SavedConfigurationError, match="changed"):
                    await native_fields.patch_saved_native_egress_hop(db, identifier, 2,
                        group_name="private-egress", path_name="path", hop_index=0,
                        changes={"mtu": 1408})
                row = await repository.saved_row(db, identifier)
                assert first_secret["private_key"] not in row["encrypted_native_config"]
                saved_entries = read_modern_entries(row["encrypted_native_config"])
                hop = saved_entries[0]["client_chains"][0]["chain"][0]
                assert hop["protocol"]["private_key"] == first_secret["private_key"]
                assert hop["protocol"]["mtu"] == 1280
                assert hop["address"] == "proxy.example.org:8443"
                assert await repository.list_assignments(db, identifier) == []
        finally:
            await engine.dispose()

    asyncio.run(exercise())


def test_egress_hop_reorder_and_remove_keep_path_identity_and_secret_values():
    first, second, third = wg_hop(awg=True), reality_hop(), wg_hop()
    original = create_native_egress_group([], name="vpn-egress", path_name="edge", hops=[first, second, third])
    ordered = reorder_native_egress_hop(original, group_name="vpn-egress", path_name="edge",
                                       from_index=0, to_index=2)
    hops = ordered[0]["client_chains"][0]["chain"]
    assert [hop["protocol"]["type"] for hop in hops] == ["reality", "wireguard", "wireguard"]
    assert hops[0]["name"] == "edge" and "name" not in hops[2]
    assert hops[2]["protocol"]["private_key"] == first["private_key"]
    assert hops[1]["protocol"]["private_key"] == third["private_key"]
    assert public_native_routes(ordered)["groups"][0]["paths"] == [{
        "member": "edge", "hops": [["reality", "vless"], ["wireguard"], ["wireguard"]],
        "amnezia": {"2": first["amnezia"]},
    }]
    assert original[0]["client_chains"][0]["chain"][0]["protocol"]["type"] == "wireguard"
    shortened = remove_native_egress_hop(ordered, group_name="vpn-egress", path_name="edge", hop_index=0)
    result = shortened[0]["client_chains"][0]["chain"]
    assert [hop["protocol"]["type"] for hop in result] == ["wireguard", "wireguard"]
    assert result[0]["name"] == "edge"
    assert result[0]["protocol"]["private_key"] == third["private_key"]
    assert result[1]["protocol"]["private_key"] == first["private_key"]
    assert public_native_routes(shortened)["groups"][0]["paths"][0]["member"] == "edge"
    single = remove_native_egress_hop(shortened, group_name="vpn-egress", path_name="edge", hop_index=1)
    with pytest.raises(ValueError, match="at least one"):
        remove_native_egress_hop(single, group_name="vpn-egress", path_name="edge", hop_index=0)
    with pytest.raises(ValueError, match="distinct"):
        reorder_native_egress_hop(original, group_name="vpn-egress", path_name="edge", from_index=1, to_index=1)
    with pytest.raises(ValueError, match="indices"):
        reorder_native_egress_hop(original, group_name="vpn-egress", path_name="edge", from_index=-1, to_index=0)
    custom = deepcopy(original)
    custom[0]["client_chains"][0]["chain"][1]["name"] = "foreign-hop"
    with pytest.raises(ValueError, match="Advanced JSON"):
        remove_native_egress_hop(custom, group_name="vpn-egress", path_name="edge", hop_index=1)
    with pytest.raises(ValidationError):
        NativeHopOrderInput(expected_revision=1, from_index=0, to_index=True)


def test_saved_native_hop_topology_changes_revision_and_keep_ciphertext(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def exercise():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'hop-order.db'}")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with sessions() as db:
                saved = await modern_draft(db, "Ordered native hops")
                identifier = saved["id"]
                first, second = wg_hop(), reality_hop()
                await native_fields.add_saved_native_egress(db, identifier, 1,
                    name="vpn-egress", path_name="edge", hops=[first, second])
                moved = await native_fields.reorder_saved_native_egress_hop(db, identifier, 2,
                    group_name="vpn-egress", path_name="edge", from_index=1, to_index=0)
                assert moved["revision"] == 3
                with pytest.raises(application.SavedConfigurationError, match="changed"):
                    await native_fields.remove_saved_native_egress_hop(db, identifier, 2,
                        group_name="vpn-egress", path_name="edge", hop_index=1)
                removed = await native_fields.remove_saved_native_egress_hop(db, identifier, 3,
                    group_name="vpn-egress", path_name="edge", hop_index=0)
                assert removed["revision"] == 4
                row = await repository.saved_row(db, identifier)
                assert first["private_key"] not in row["encrypted_native_config"]
                entries = read_modern_entries(row["encrypted_native_config"])
                assert entries[0]["client_chains"][0]["chain"][0]["name"] == "edge"
                assert entries[0]["client_chains"][0]["chain"][0]["protocol"]["private_key"] == first["private_key"]
                assert await repository.list_assignments(db, identifier) == []
        finally:
            await engine.dispose()

    asyncio.run(exercise())


def test_insert_native_egress_hop_preserves_existing_credentials_and_path_identity():
    first, second, inserted = wg_hop(), reality_hop(), wg_hop(awg=True)
    original = create_native_egress_group([], name="vpn-egress", path_name="edge", hops=[first, second])
    original_chain = original[0]["client_chains"][0]["chain"]
    for position in range(3):
        changed = insert_native_egress_hop(
            original, group_name="vpn-egress", path_name="edge",
            position=position, hop=inserted,
        )
        chain = changed[0]["client_chains"][0]["chain"]
        assert len(chain) == 3
        assert chain[position]["protocol"]["private_key"] == inserted["private_key"]
        assert chain[position]["protocol"]["amnezia"]["version"] == "3.1"
        assert chain[0]["name"] == "edge"
        assert all("name" not in item for item in chain[1:])
        for original_index in range(2):
            target_index = original_index + (1 if position <= original_index else 0)
            old = original_chain[original_index]
            expected = deepcopy(old)
            if position == 0:
                expected.pop("name", None)
            assert chain[target_index] == expected
        overview = public_native_routes(changed)
        assert overview["groups"][0]["paths"][0]["member"] == "edge"
        assert [item[0] for item in overview["groups"][0]["paths"][0]["hops"]] == [
            item["protocol"]["type"] for item in chain
        ]
        assert first["private_key"] not in str(overview)
    assert original[0]["client_chains"][0]["chain"] == original_chain
    model = NativeEgressHopInsertInput(expected_revision=3, position=1, hop=inserted)
    assert model.hop.protocol == "wireguard"
    assert model.model_dump(mode="json")["hop"]["private_key"] == inserted["private_key"]


def test_insert_native_hop_rejects_bad_position_unsupported_shapes_and_full_paths():
    original = create_native_egress_group([], name="vpn-egress", path_name="edge", hops=[wg_hop(), reality_hop()])
    valid = wg_hop()
    for position in (-1, 4, True):
        with pytest.raises((ValueError, TypeError)):
            insert_native_egress_hop(original, group_name="vpn-egress", path_name="edge",
                                      position=position, hop=valid)
    for group_name, path_name in (("missing", "edge"), ("vpn-egress", "missing")):
        with pytest.raises(ValueError):
            insert_native_egress_hop(original, group_name=group_name, path_name=path_name,
                                      position=1, hop=valid)
    custom = deepcopy(original)
    custom[0]["client_chains"][0]["chain"][1]["name"] = "foreign-hop"
    with pytest.raises(ValueError, match="Advanced JSON"):
        insert_native_egress_hop(custom, group_name="vpn-egress", path_name="edge",
                                  position=1, hop=valid)
    for wrong in ({**valid, "endpoint": "http://wrong.example.org:443"},
                  {**valid, "protocol": "wrong"}):
        with pytest.raises(ValueError):
            insert_native_egress_hop(original, group_name="vpn-egress", path_name="edge",
                                      position=1, hop=wrong)
    full = insert_native_egress_hop(original, group_name="vpn-egress", path_name="edge",
                                    position=1, hop=valid)
    with pytest.raises(ValueError, match="at most three"):
        insert_native_egress_hop(full, group_name="vpn-egress", path_name="edge",
                                  position=0, hop=valid)
    with pytest.raises(ValidationError):
        NativeEgressHopInsertInput(expected_revision=3, position=True, hop=valid)
    with pytest.raises(ValidationError):
        NativeEgressHopInsertInput(expected_revision=3, position=1, hop={**valid, "private_key": "bad"})


def test_saved_native_insert_hop_revision_protects_secrets_and_avoids_node_apply(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def exercise():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'insert-egress-hop.db'}")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with sessions() as db:
                saved = await modern_draft(db, "Insert protected hop")
                identifier = saved["id"]
                first, second = wg_hop(), reality_hop()
                created = await native_fields.add_saved_native_egress(db, identifier, 1,
                    name="vpn-egress", path_name="edge", hops=[first, second])
                assert created["revision"] == 2
                added = wg_hop(awg=True)
                changed = await native_fields.insert_saved_native_egress_hop(db, identifier, 2,
                    group_name="vpn-egress", path_name="edge", position=0, hop=added)
                assert changed["revision"] == 3
                with pytest.raises(application.SavedConfigurationError, match="changed"):
                    await native_fields.insert_saved_native_egress_hop(db, identifier, 2,
                        group_name="vpn-egress", path_name="edge", position=1, hop=added)
                row = await repository.saved_row(db, identifier)
                for secret in (first["private_key"], added["private_key"], second["user_id"]):
                    assert secret not in row["encrypted_native_config"]
                chain = read_modern_entries(row["encrypted_native_config"])[0]["client_chains"][0]["chain"]
                assert chain[0]["name"] == "edge"
                assert chain[0]["protocol"]["private_key"] == added["private_key"]
                assert chain[1]["protocol"]["private_key"] == first["private_key"]
                assert "name" not in chain[1]
                assert await repository.list_assignments(db, identifier) == []
        finally:
            await engine.dispose()

    asyncio.run(exercise())


def test_editor_document_egress_commands_are_strict_and_serialize_nested_hops_write_only():
    wg = wg_hop(awg=True)
    reality = reality_hop()
    body = EditorDocumentInput(expected_revision=1, egress_changes=[
        {"operation": "egress_group_create", "name": "vpn-egress", "path_name": "edge-a", "hops": [wg]},
        {"operation": "egress_path_create", "group_name": "vpn-egress", "path_name": "edge-b",
         "hops": [reality]},
        {"operation": "egress_hop_patch", "group_name": "vpn-egress", "path_name": "edge-b",
         "hop_index": 0, "changes": {"endpoint": "next.example.org:443", "sni": "next.example.org"}},
    ])
    payloads = [_editor_egress_change_payload(item) for item in body.egress_changes]
    assert payloads[0]["hops"][0]["private_key"] == wg["private_key"]
    assert payloads[0]["hops"][0]["amnezia"]["version"] == "3.1"
    assert payloads[1]["hops"][0]["user_id"] == reality["user_id"]
    assert payloads[2]["changes"] == {"endpoint": "next.example.org:443", "sni": "next.example.org"}
    assert "private_key" not in payloads[2]["changes"]
    null_patch = EditorDocumentInput(expected_revision=1, egress_changes=[{
        "operation": "egress_hop_patch", "group_name": "vpn-egress", "path_name": "edge-b",
        "hop_index": 0, "changes": {"endpoint": None, "mtu": 1280},
    }])
    assert _editor_egress_change_payload(null_patch.egress_changes[0])["changes"] == {
        "endpoint": None, "mtu": 1280,
    }
    for invalid in (
        {"operation": "egress_hop_remove", "group_name": "vpn-egress",
         "path_name": "edge-a", "hop_index": True},
        {"operation": "egress_hop_reorder", "group_name": "vpn-egress",
         "path_name": "edge-a", "from_index": 0, "to_index": "1"},
        {"operation": "egress_hop_patch", "group_name": "vpn-egress",
         "path_name": "edge-a", "hop_index": 0, "changes": {"private_key": "x", "unknown": "x"}},
        {"operation": "egress_path_remove", "group_name": "vpn-egress",
         "path_name": "edge-a", "unexpected": True},
    ):
        with pytest.raises(ValidationError):
            EditorDocumentInput(expected_revision=1, egress_changes=[invalid])


def test_editor_document_previews_and_saves_ordered_egress_operations_once(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def exercise():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'egress-document.db'}")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with sessions() as db:
                saved = await modern_draft(db, "Unified egress Draft")
                identifier = saved["id"]
                first_wg, first_reality, second_wg, inserted_reality = (
                    wg_hop(awg=True), reality_hop(), wg_hop(), reality_hop(),
                )
                changes = [
                    {"operation": "egress_group_create", "name": "vpn-egress",
                     "path_name": "edge-a", "hops": [first_wg, first_reality]},
                    {"operation": "egress_path_create", "group_name": "vpn-egress",
                     "path_name": "edge-b", "hops": [second_wg]},
                    {"operation": "egress_hop_insert", "group_name": "vpn-egress",
                     "path_name": "edge-b", "position": 0, "hop": inserted_reality},
                    {"operation": "egress_hop_patch", "group_name": "vpn-egress",
                     "path_name": "edge-b", "hop_index": 0,
                     "changes": {"endpoint": "patched.example.org:8443", "sni": "patched.example.org"}},
                    {"operation": "egress_hop_reorder", "group_name": "vpn-egress",
                     "path_name": "edge-b", "from_index": 0, "to_index": 1},
                    {"operation": "egress_hop_remove", "group_name": "vpn-egress",
                     "path_name": "edge-b", "hop_index": 0},
                    {"operation": "egress_path_remove", "group_name": "vpn-egress", "path_name": "edge-a"},
                ]
                policies = [{"name": "vpn-egress", "strategy": "selector", "default": "edge-b"}]
                preview = await draft_editor.preview_saved_editor_document(
                    db, identifier, 1, egress_changes=changes, group_policies=policies,
                )
                assert preview["revision"] == 1
                assert preview["routing_graph"]["groups"][0]["strategy"] == "selector"
                assert preview["routing_graph"]["groups"][0]["default"] == "edge-b"
                assert preview["routing_graph"]["groups"][0]["paths"] == [{
                    "member": "edge-b", "hops": [["reality", "vless"]],
                }]
                for secret in (
                    first_wg["private_key"], first_wg["peer_public_key"],
                    first_reality["user_id"], second_wg["private_key"],
                    inserted_reality["user_id"], inserted_reality["public_key"],
                ):
                    assert secret not in str(preview)
                assert (await repository.saved_row(db, identifier))["revision"] == 1

                changed = await draft_editor.update_saved_editor_document(
                    db, identifier, 1, egress_changes=changes, group_policies=policies,
                )
                assert changed["revision"] == 2
                with pytest.raises(application.SavedConfigurationError, match="changed"):
                    await draft_editor.preview_saved_editor_document(db, identifier, 1, egress_changes=changes)
                row = await repository.saved_row(db, identifier)
                assert row["revision"] == 2
                entries = read_modern_entries(row["encrypted_native_config"])
                assert len(entries) == 1
                group = entries[0]
                assert group["client_group"] == "vpn-egress"
                assert group["type"] == "selector" and group["default"] == "edge-b"
                chain = group["client_chains"][0]["chain"]
                assert len(chain) == 1 and chain[0]["name"] == "edge-b"
                assert chain[0]["address"] == "patched.example.org:8443"
                assert chain[0]["protocol"]["sni_hostname"] == "patched.example.org"
                assert chain[0]["protocol"]["public_key"] == inserted_reality["public_key"]
                assert await repository.list_assignments(db, identifier) == []
        finally:
            await engine.dispose()

    asyncio.run(exercise())
