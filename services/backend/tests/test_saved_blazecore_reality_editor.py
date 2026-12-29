"""Saved native REALITY visual editor; no old keys, short IDs or VLESS UUID in API."""

import asyncio
import base64
import os
from copy import deepcopy
from uuid import UUID, uuid4

import pytest
from cryptography.fernet import Fernet
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.blazecore_native_gate.adapters.document import BlazeNativeEditorInput, validate_document_entries
from app.composable_presets.domain import CompositionError
from app.core_configs_catalog.adapters import editor as application, repository
from app.core_configs_catalog.adapters.json_source import apply_source, referenced_source
from app.core_configs_catalog.adapters.preset_overlays import assert_preserved_binding_targets
from app.core_configs_catalog.adapters.scoped_grants import scoped_request
from app.core_configs_catalog.domain.reality import (
    change_reality_listener,
    editable_reality_listener,
    native_reality_entry,
    public_reality_listeners,
)
from app.db.base import Base
from app.db.models import node_agent_blazecore_profiles
from app.routers import core_catalog_fields_http as native_fields
from app.routers.saved_core_configs import (
    NativeRealityCreateInput,
    NativeRealityUpdateInput,
    list_saved_reality_listeners,
)
from tests.core_editor_fixtures import modern_draft, read_modern_entries
from tests.database import isolated_engine


def reality_fields():
    return {
        "name": "reality-inbound", "bind_host": "0.0.0.0", "port": 29443,
        "sni": "edge.example.org", "destination": "edge.example.org:443",
        "private_key": base64.urlsafe_b64encode(os.urandom(32)).decode().rstrip("="),
        "short_id": "0123456789abcdef", "vless_user_id": str(uuid4()),
    }


def test_new_reality_blocks_until_direct_is_explicit_and_survives_roundtrip():
    from app.core_catalog_fields.domain.codec import import_document, project_record, source_record
    from app.core_configs_catalog.domain import linked_native_route, public_native_routes
    from app.core_configs_catalog.domain.portable import project_xray

    entry = native_reality_entry(**reality_fields())
    entries = [entry]
    for mode in ("block", "direct", "block"):
        assert public_native_routes(entries)["inbounds"][0]["mode"] == mode
        record = source_record(entries)
        assert project_record(record) == entries
        assert project_xray(entries, limit=1).config["routing"]["rules"][-1]["outboundTag"] == mode
        entries = linked_native_route(entries, entry["name"], "direct" if mode == "block" else "block", None)
    document = record["document"]
    document["inbounds"][entry["name"]]["routing"] = "allow-all-direct"
    document.pop("routing", None)
    assert public_native_routes(import_document(document))["inbounds"][0]["mode"] == "direct"


def test_reality_listener_is_native_and_secret_safe():
    entry = native_reality_entry(**reality_fields())
    assert BlazeNativeEditorInput(expected_generation=1, expected_revision=0, entries=[entry]).entries == [entry]
    assert entry["protocol"]["type"] == "tls"
    assert entry["protocol"]["reality_targets"]["edge.example.org"]["protocol"]["type"] == "vless"
    public = public_reality_listeners([entry])
    assert public == [{"name": "reality-inbound", "bind_host": "0.0.0.0",
                       "port": 29443, "target_count": 1, "managed_users": False, "has_private_key": True}]
    for private in (entry["protocol"]["reality_targets"]["edge.example.org"]["private_key"],
                    "edge.example.org", "0123456789abcdef", entry["protocol"]["reality_targets"]["edge.example.org"]["protocol"]["user_id"]):
        assert private not in str(public)
    assert editable_reality_listener(entry)


def test_scoped_reality_replaces_only_the_static_credential():
    fields = reality_fields()
    original = native_reality_entry(**fields)
    changed, = change_reality_listener([original], name=fields["name"], bind_host=fields["bind_host"],
                                       port=fields["port"], managed_users=True)
    assert changed == native_reality_entry(**{**fields, "managed_users": True, "vless_user_id": None})
    assert fields["vless_user_id"] not in str(changed)
    assert validate_document_entries([changed], {}) == [fields["name"]]
    assert scoped_request({"document": {"inbounds": {fields["name"]: changed}}})
    assert not scoped_request({"document": {"inbounds": {fields["name"]: original}}})
    target = changed["protocol"]["reality_targets"][fields["sni"]]
    target["protocol"]["user_id"] = fields["vless_user_id"]
    with pytest.raises(ValueError):
        validate_document_entries([changed], {})


def test_owner_source_shows_reality_reference_and_preserves_inline_credentials_underneath():
    fields = reality_fields()
    original = [native_reality_entry(**fields)]
    preset = {"kind": "shared.reality", "block_id": str(uuid4()), "name": "Edge",
              "insertion_mode": "merge", "target_pointer": "/inbounds/reality-inbound/protocol/reality_targets/0"}
    source = referenced_source(original, [preset])
    target = source["inbounds"]["reality-inbound"]["protocol"]["reality_targets"][fields["sni"]]
    assert target["private_key"] == target["short_ids"] == {"$preset": "Edge", "id": preset["block_id"]}
    assert target["protocol"]["user_id"] == fields["vless_user_id"]
    assert fields["private_key"] not in str(source)
    assert apply_source(original, source, [preset]) == original


@pytest.mark.parametrize(("mode", "path"), [
    ("append", None),
    ("merge", "/inbounds/reality-inbound/protocol"),
    ("concat", "/inbounds/reality-inbound/protocol/reality_targets/0/short_ids"),
    ("replace", "/inbounds/reality-inbound/protocol/reality_targets/0/private_key"),
])
def test_source_checks_binding_shape_and_position(mode, path):
    original = [native_reality_entry(**reality_fields())]
    binding = {"kind": "fragment", "name": "Example", "block_id": str(uuid4()),
               "insertion_mode": mode, "target_pointer": path}
    source = referenced_source(original, [binding])
    assert apply_source(original, source, [binding]) == original
    with pytest.raises(ValueError, match="references"):
        apply_source(original, source, [])
    with pytest.raises(ValueError, match="references"):
        apply_source(original, referenced_source(original, []), [binding])
    with pytest.raises(ValueError, match="references"):
        apply_source(original, source, [{**binding, "block_id": str(uuid4())}])
    with pytest.raises(ValueError, match="references"):
        apply_source(original, {**source, "bogus": {"$preset": "Example", "id": binding["block_id"]}}, [binding])


def test_managed_reality_keeps_preset_identity_and_material():
    fields = reality_fields()
    original = [native_reality_entry(**fields)]
    bindings = [{"block_kind": "shared.reality", "insertion_mode": "merge",
                 "target_pointer": "/inbounds/reality-inbound/protocol/reality_targets/0"}]
    changed = change_reality_listener(original, name=fields["name"], bind_host=fields["bind_host"],
                                      port=fields["port"], managed_users=True)
    assert_preserved_binding_targets(original, changed, bindings)
    changed[0]["protocol"]["reality_targets"][fields["sni"]]["short_ids"] = ["beef"]
    with pytest.raises(CompositionError):
        assert_preserved_binding_targets(original, changed, bindings)


def test_reality_port_patch_keeps_target_vless_and_routing_byte_for_byte():
    entry = native_reality_entry(**reality_fields())
    original = deepcopy(entry)
    changed = change_reality_listener([entry], name="reality-inbound", bind_host="127.0.0.1", port=29555)
    assert changed[0]["address"] == "127.0.0.1:29555"
    assert changed[0]["protocol"] == original["protocol"]
    assert changed[0]["rules"] == original["rules"]
    assert entry == original
    with pytest.raises(ValueError, match="safely"):
        change_reality_listener([entry], name="nonexistent", bind_host="127.0.0.1", port=29555)
    multi_target = deepcopy(entry)
    second = deepcopy(multi_target["protocol"]["reality_targets"]["edge.example.org"])
    second["short_ids"] = ["aabbccdd"]
    multi_target["protocol"]["reality_targets"]["edge2.example.org"] = second
    assert editable_reality_listener(multi_target)
    multi_public = public_reality_listeners([multi_target])
    assert multi_public == [{
        "name": "reality-inbound", "bind_host": "0.0.0.0", "port": 29443,
        "target_count": 2, "managed_users": False, "has_private_key": True,
    }]
    for private in (second["private_key"], "edge2.example.org", "aabbccdd",
                    second["protocol"]["user_id"]):
        assert private not in str(multi_public)
    multi_original = deepcopy(multi_target)
    multi_changed = change_reality_listener([multi_target], name="reality-inbound",
                                             bind_host="127.0.0.1", port=29556)
    assert multi_changed[0]["address"] == "127.0.0.1:29556"
    assert multi_changed[0]["protocol"] == multi_original["protocol"]
    assert multi_target == multi_original

    mixed = deepcopy(entry)
    mixed["protocol"]["tls_targets"] = {"edge.example.org": {"protocol": {"type": "vless"}}}
    assert not editable_reality_listener(mixed)
    assert public_reality_listeners([mixed]) == []
    non_vless = deepcopy(entry)
    non_vless["protocol"]["reality_targets"]["edge.example.org"]["protocol"]["type"] = "trojan"
    assert not editable_reality_listener(non_vless)
    assert public_reality_listeners([non_vless]) == []


def test_reality_rejects_bad_host_port_key_sni_shortid_and_vless_uuid():
    fields = reality_fields()
    for key, wrong in [
        ("name", "waylane-system"), ("bind_host", "example.org"),
        ("port", 443), ("sni", "UPPER.example.org"),
        ("destination", "edge.example.org:0"),
        ("private_key", "REPLACE_WITH_BASE64_PRIVATE_KEY"),
        ("short_id", "12AB34"), ("vless_user_id", str(uuid4()).upper()),
    ]:
        with pytest.raises(ValueError):
            native_reality_entry(**(fields | {key: wrong}))
    with pytest.raises(ValidationError):
        NativeRealityCreateInput(**(fields | {"expected_revision": "1"}))
    with pytest.raises(ValidationError):
        NativeRealityUpdateInput(expected_revision=1, bind_host="127.0.0.1", port=29443,
                                 private_key="forbidden")


def test_saved_reality_creation_cas_and_redacted_projection(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    async def exercise():
        engine = isolated_engine()
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine,expire_on_commit=False)
        try:
            async with sessions() as db:
                saved = await modern_draft(db, "Native REALITY Editor")
                fields = reality_fields()
                created = await native_fields.add_saved_reality_listener(db, saved["id"], 1, **fields)
                assert created["revision"] == 2
                projection = await list_saved_reality_listeners(UUID(saved["id"]), db)
                assert projection["revision"] == 2
                assert projection["items"][0]["target_count"] == 1
                assert fields["private_key"] not in str(projection)
                assert fields["vless_user_id"] not in str(projection)
                with pytest.raises(application.SavedConfigurationError, match="changed"):
                    await native_fields.patch_saved_reality_listener(db,saved["id"],1,fields["name"],"0.0.0.0",29445)
                updated=await native_fields.patch_saved_reality_listener(db,saved["id"],2,fields["name"],"0.0.0.0",29445)
                assert updated["revision"] == 3
                row=await repository.saved_row(db,saved["id"])
                assert fields["private_key"] not in row["encrypted_native_config"]
                stored=read_modern_entries(row["encrypted_native_config"])
                assert stored[0]["address"] == "0.0.0.0:29445"
                assert stored[0]["protocol"]["reality_targets"][fields["sni"]]["private_key"] == fields["private_key"]
                assert (await db.execute(select(node_agent_blazecore_profiles))).all() == []
        finally:await engine.dispose()
    asyncio.run(exercise())
