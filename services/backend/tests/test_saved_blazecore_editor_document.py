"""One editor Save commits native visual changes with guarded JSON atomically."""

import asyncio
import base64
import json
from copy import deepcopy
from types import SimpleNamespace
from uuid import UUID

import pytest
from cryptography.fernet import Fernet
from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.blazecore_profile.adapters import document_profile_payload
from app.composable_presets import adapters as presets
from app.core_configs_catalog.adapters import editor as application, inbound_queries, repository
from app.core_configs_catalog.adapters.native_json_view import (
    NativeJsonEditError,
    apply_protected_json_document,
    protected_json_document,
)
from app.core_configs_catalog.adapters.preset_bindings import compiled_saved_entries
from app.core_configs_catalog.domain import local_proxy_entry, managed_xhttp_entry
from app.core_configs_catalog.domain.reality import native_reality_entry
from app.core_configs_catalog.domain.wireguard import new_wg_listener
from app.core_editor_draft import adapters as draft_editor
from app.db.base import Base
from app.db.models import node_agent_blazecore_profiles
from app.routers import core_catalog_fields_http as native_fields
from app.routers.saved_core_configs import (
    EditorDocumentInput,
    create_blazecore_editor_document,
    get_blazecore_config,
    get_saved_protected_native_json,
    owner_editor_json,
    preview_blazecore_editor_document,
    save_blazecore_editor_document,
)
from tests.core_editor_fixtures import append_modern_entries, modern_draft, read_modern_entries
from tests.database import isolated_engine
from tests.test_saved_blazecore_protected_json import group, listener


def test_legacy_draft_is_not_silently_converted_by_modern_editor(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def exercise():
        engine = isolated_engine()
        try:
            async with engine.begin() as conn:
                await conn.run_sync(Base.metadata.create_all)
            sessions = async_sessionmaker(engine, expire_on_commit=False)
            async with sessions() as db:
                legacy = await application.create_saved_configuration(db, "An existing pilot")
                ident = UUID(legacy["id"])
                await application.add_local_proxy(db, legacy["id"], 1, "pilot", "socks",
                                                  32033, "synthetic", "synthetic-password")
                before = await repository.saved_row(db, legacy["id"])
                assert (await inbound_queries.list_local_proxy_editor(db, legacy["id"]))["items"][0]["name"] == "pilot"
                assert (await get_blazecore_config(ident, db, None))["editor_format"] == "unsupported"
                with pytest.raises(HTTPException, match="not a modern") as rejected:
                    await get_saved_protected_native_json(ident, db, None)
                assert rejected.value.status_code == 409
                with pytest.raises(HTTPException, match="not a modern") as rejected:
                    await save_blazecore_editor_document(
                        ident, EditorDocumentInput(expected_revision=2, name="must not change"), db, None,
                    )
                assert rejected.value.status_code == 409
                with pytest.raises(application.SavedConfigurationError, match="not a modern"):
                    await native_fields.append_saved_native_entries(db, legacy["id"], 2, [listener()])
                assert await repository.saved_row(db, legacy["id"]) == before
                seed = await get_blazecore_config("new", db, None)
                assert seed["editor_format"] == "json-v1"
                created = await create_blazecore_editor_document(
                    EditorDocumentInput(expected_revision=1, name="A new canonical draft"), db, None, None,
                )
                assert created["editor_format"] == "json-v1"
                view = await get_saved_protected_native_json(UUID(created["id"]), db, None)
                assert view["document"] == {"version": 1, "inbounds": {}}
        finally:
            await engine.dispose()

    asyncio.run(exercise())


def test_guarded_json_projects_and_validates_the_safe_xhttp_path(monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    source = [managed_xhttp_entry("private-xhttp", "127.0.0.1", 31002, "/before")]
    projection = protected_json_document(source, "native-editor", 3)
    assert projection[0]["protocol"]["path"] == "/before"
    edited = deepcopy(projection)
    edited[0]["protocol"]["path"] = "/after"
    changed = apply_protected_json_document(source, edited, "native-editor", 3)
    assert changed[0]["protocol"]["path"] == "/after"
    assert source[0]["protocol"]["path"] == "/before"
    invalid = deepcopy(projection)
    invalid[0]["protocol"]["path"] = "https://outside.example/path"
    with pytest.raises(NativeJsonEditError, match="XHTTP path"):
        apply_protected_json_document(source, invalid, "native-editor", 3)


def test_proxy_account_list_editor_roundtrip(monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def exercise():
        engine = isolated_engine()
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        try:
            async with async_sessionmaker(engine, expire_on_commit=False)() as db:
                identifier = UUID((await modern_draft(db, "Proxy accounts"))["id"])
                body = EditorDocumentInput(expected_revision=1, inbound_changes=[{
                    "operation": "local_proxy_create", "name": "local-http", "kind": "http",
                    "port": 30101, "users": [{"username": "alice", "password": "alice-private"},
                                              {"username": "bob", "password": "bob-private"}],
                }])
                preview = await preview_blazecore_editor_document(identifier, body, db, None)
                assert preview["inbounds"]["proxies"][0]["account_count"] == 2
                assert not preview["inbounds"]["endpoints"]
                assert "alice" not in str(preview) and "bob" not in str(preview)
                await save_blazecore_editor_document(identifier, body, db, None)
                row = await repository.saved_row(db, str(identifier))
                payload = await document_profile_payload(db, {
                    "revision": 2, "host": None, "ports": {},
                    "encrypted_native_config": row["encrypted_native_config"],
                })
                assert payload["required_capabilities"] == {"proxy_users": 1}
                edit = EditorDocumentInput(expected_revision=2, inbound_changes=[{
                    "operation": "local_proxy_update", "name": "local-http", "users": [{"source": 1}],
                }])
                source = await owner_editor_json(identifier, edit, db=db)
                protocol = source["document"]["inbounds"]["local-http"]["protocol"]
                assert protocol == {"type": "http", "username": "bob", "password": "bob-private"}
        finally:
            await engine.dispose()

    asyncio.run(exercise())


def test_editor_document_presets_stage_attach_detach_with_native_changes(tmp_path, monkeypatch):
    """The Core ciphertext and reference table share one CAS transaction."""
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    with pytest.raises(ValidationError):
        EditorDocumentInput(expected_revision=1, preset_binding_changes=[{
            "operation": "preset_binding_attach", "block_id": "not-uuid",
            "expected_block_revision": 1, "insertion_mode": "replace",
            "target_pointer": "/0/protocol/password",
        }])

    async def exercise():
        engine = isolated_engine()
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with sessions() as db:
                saved = await modern_draft(db, "Preset shared Draft")
                identifier = saved["id"]
                secret = "operator-only-long-password"
                block = await presets.create_block(
                    db, engine="blazecore", kind="secret-field",
                    name="Shared proxy password", document=secret,
                )
                attached = {
                    "operation": "preset_binding_attach", "block_id": block["id"],
                    "expected_block_revision": block["revision"], "pin": True,
                    "insertion_mode": "replace", "target_pointer": "/0/protocol/password",
                }
                initial = {
                    "operation": "local_proxy_create", "name": "local-socks",
                    "kind": "socks", "port": 31670,
                    "username": "operator-user", "password": "stored-placeholder",
                }
                body = EditorDocumentInput(
                    expected_revision=1, inbound_changes=[initial],
                    preset_binding_changes=[attached],
                )
                preview = await preview_blazecore_editor_document(UUID(identifier), body, db, None)
                assert preview["revision"] == 1
                rendered = await preview_blazecore_editor_document(UUID(identifier), body, db, None, render=True)
                assert set(rendered) == {"revision", "document"}
                assert "local-socks" in rendered["document"]["inbounds"]
                assert secret not in str(rendered) and "stored-placeholder" not in str(rendered)
                source = await owner_editor_json(UUID(identifier), body, db=db)
                protocol = source["document"]["inbounds"]["local-socks"]["protocol"]
                assert protocol["password"] == {"$preset": block["name"], "id": block["id"], "version": 1}
                assert secret not in str(source) and "stored-placeholder" not in str(source)
                protocol["username"] = "changed"
                native = EditorDocumentInput(
                    expected_revision=1, preset_binding_changes=[attached],
                    json_steps=[{"document": source["document"], "native": True, "binding_count": 1, "inbound_changes": [initial]}],
                )
                result = await owner_editor_json(UUID(identifier), native, render=True, db=db)
                effective = result["document"]["inbounds"]["local-socks"]["protocol"]
                assert effective["password"] == secret and effective["username"] == "changed"
                assert "$preset" not in str(result)
                forged = native.model_copy(deep=True)
                forged.json_steps[0].document["inbounds"]["local-socks"]["protocol"]["password"]["id"] = "other"
                with pytest.raises(HTTPException) as invalid:
                    await owner_editor_json(UUID(identifier), forged, db=db)
                assert invalid.value.status_code == 422
                detached = EditorDocumentInput(
                    expected_revision=1, json_steps=native.json_steps,
                    preset_binding_changes=[attached, {"operation": "preset_binding_detach", "block_id": block["id"]}],
                )
                original = await owner_editor_json(UUID(identifier), detached, db=db)
                assert original["document"]["inbounds"]["local-socks"]["protocol"]["password"] == "stored-placeholder"
                original["document"]["inbounds"]["local-socks"]["protocol"]["username"] = "after-detach"
                second = native.json_steps[0].model_copy(update={
                    "binding_count": 2, "document": original["document"], "inbound_changes": [],
                })
                detached.json_steps.append(second)
                assert await owner_editor_json(UUID(identifier), detached, db=db) == original
                second.binding_count = 0
                with pytest.raises(HTTPException) as out_of_order:
                    await owner_editor_json(UUID(identifier), detached, db=db)
                assert out_of_order.value.status_code == 422
                assert preview["preset_preview"]["block_id"] == block["id"]
                assert preview["preset_preview"]["target_pointer"] == "/inbounds/local-socks/protocol/password"
                assert preview["preset_bindings"]["bindings"][0]["block_id"] == block["id"]
                assert preview["inbounds"]["proxies"][0]["name"] == "local-socks"
                assert secret not in str(preview)
                assert "stored-placeholder" not in str(preview)
                assert (await repository.saved_row(db, identifier))["revision"] == 1
                assert await repository.list_preset_bindings(db, identifier) == []

                # A DB write failure after the Core CAS must roll back both tables.
                await db.execute(text("ALTER TABLE blazecore_preset_bindings ADD CONSTRAINT reject_binding CHECK (false) NOT VALID"))
                await db.commit()
                with pytest.raises(HTTPException) as atomic_error:
                    await save_blazecore_editor_document(UUID(identifier), body, db, None)
                assert atomic_error.value.status_code == 409
                assert (await repository.saved_row(db, identifier))["revision"] == 1
                assert await repository.list_preset_bindings(db, identifier) == []
                await db.execute(text("ALTER TABLE blazecore_preset_bindings DROP CONSTRAINT reject_binding"))
                await db.commit()

                owner = SimpleNamespace(is_owner=True)
                changed = await save_blazecore_editor_document(UUID(identifier), native, db, owner)
                assert changed["revision"] == 2
                current = EditorDocumentInput(expected_revision=2)
                reloaded = await owner_editor_json(UUID(identifier), current, db=db)
                assert reloaded["document"] == source["document"]
                with pytest.raises(HTTPException) as concurrent:
                    await save_blazecore_editor_document(UUID(identifier), native, db, owner)
                assert concurrent.value.status_code == 409
                assert concurrent.value.detail == {"code": "document_revision_conflict"}
                with pytest.raises(HTTPException) as stale_preview:
                    await preview_blazecore_editor_document(UUID(identifier), body, db, None, render=True)
                assert stale_preview.value.status_code == 409
                assert stale_preview.value.detail == concurrent.value.detail
                with pytest.raises(HTTPException) as stale_source:
                    await owner_editor_json(UUID(identifier), body, db=db)
                assert stale_source.value.detail == concurrent.value.detail
                row = await repository.saved_row(db, identifier)
                assert secret not in row["encrypted_native_config"]
                assert "stored-placeholder" not in row["encrypted_native_config"]
                raw = read_modern_entries(row["encrypted_native_config"])
                assert raw[0]["protocol"]["password"] == "stored-placeholder"
                compiled = await compiled_saved_entries(db, row, document_v1=True)
                assert compiled[0]["protocol"]["password"] == secret
                assert len(await repository.list_preset_bindings(db, identifier)) == 1

                with pytest.raises(HTTPException) as stale:
                    await save_blazecore_editor_document(UUID(identifier), body, db, None)
                assert stale.value.status_code == 409

                bad = EditorDocumentInput(expected_revision=2, preset_binding_changes=[
                    {"operation": "preset_binding_detach", "block_id": block["id"]},
                    {**attached, "expected_block_revision": block["revision"] + 1},
                ])
                with pytest.raises(HTTPException) as rejected:
                    await preview_blazecore_editor_document(UUID(identifier), bad, db, None, render=True)
                assert rejected.value.status_code == 409
                assert rejected.value.detail != concurrent.value.detail
                assert (await repository.saved_row(db, identifier))["revision"] == 2

                # A detached block can be rebound to a newly staged listener in one Save.
                rebind = EditorDocumentInput(expected_revision=2, inbound_changes=[{
                    "operation": "local_proxy_create", "name": "second-socks",
                    "kind": "socks", "port": 31671, "username": "second-user",
                    "password": "second-placeholder",
                }], preset_binding_changes=[
                    {"operation": "preset_binding_detach", "block_id": block["id"]},
                    {**attached, "target_pointer": "/1/protocol/password"},
                ])
                rebind_preview = await preview_blazecore_editor_document(
                    UUID(identifier), rebind, db, None,
                )
                assert rebind_preview["preset_bindings"]["bindings"][0]["target_pointer"] == "/inbounds/second-socks/protocol/password"
                assert secret not in str(rebind_preview)
                rebound = await save_blazecore_editor_document(UUID(identifier), rebind, db, None)
                assert rebound["revision"] == 3
                row = await repository.saved_row(db, identifier)
                assert read_modern_entries(row["encrypted_native_config"])[1]["protocol"]["password"] == "second-placeholder"
                assert (await compiled_saved_entries(db, row, document_v1=True))[1]["protocol"]["password"] == secret

                detach_and_rotate = EditorDocumentInput(expected_revision=3, inbound_changes=[{
                    "operation": "local_proxy_update", "name": "local-socks", "password": "fresh-password",
                }], preset_binding_changes=[{
                    "operation": "preset_binding_detach", "block_id": block["id"],
                }])
                staged = await preview_blazecore_editor_document(
                    UUID(identifier), detach_and_rotate, db, None,
                )
                assert staged["preset_bindings"]["bindings"] == []
                assert staged["revision"] == 3
                result = await save_blazecore_editor_document(
                    UUID(identifier), detach_and_rotate, db, None,
                )
                assert result["revision"] == 4
                row = await repository.saved_row(db, identifier)
                assert row["revision"] == 4
                assert await repository.list_preset_bindings(db, identifier) == []
                assert read_modern_entries(row["encrypted_native_config"])[0]["protocol"]["password"] == "fresh-password"
                assert await repository.list_assignments(db, identifier) == []
        finally:
            await engine.dispose()

    asyncio.run(exercise())


def test_editor_document_input_rejects_unknown_and_untyped_operations():
    with pytest.raises(ValidationError):
        EditorDocumentInput(expected_revision=1, routing_links=[{
            "name": "office-socks", "mode": "delete", "group_name": "vpn-egress",
        }])
    with pytest.raises(ValidationError):
        EditorDocumentInput(expected_revision=1, group_policies=[{
            "name": "vpn-egress", "strategy": "url-test", "default": None,
        }])
    with pytest.raises(ValidationError):
        EditorDocumentInput(expected_revision=1, routing_links=[{
            "name": "office-socks", "mode": "group", "arbitrary_key": "unsafe",
        }])
    with pytest.raises(ValidationError):
        EditorDocumentInput(expected_revision=1, inbound_changes=[{
            "operation": "delete_listener", "name": "office-socks",
        }])
    with pytest.raises(ValidationError):
        EditorDocumentInput(expected_revision=1, inbound_changes=[{
            "operation": "local_proxy_create", "name": "proxy", "kind": "socks",
            "port": 31001, "username": "user",
        }])
    with pytest.raises(ValidationError):
        EditorDocumentInput(expected_revision=1, inbound_changes=[{
            "operation": "wireguard_peer_remove", "name": "wg-in", "index": True,
        }])
    with pytest.raises(ValidationError):
        EditorDocumentInput(expected_revision=1, entry_changes=[{
            "operation": "native_entry_remove", "kind": "secret", "name": "wg-in",
        }])
    with pytest.raises(ValidationError):
        EditorDocumentInput(expected_revision=1, entry_changes=[{
            "operation": "native_entry_remove", "kind": "listener", "name": "wg-in",
            "arbitrary": True,
        }])


def test_editor_document_atomic_mixed_save_and_conflicts(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def exercise():
        engine = isolated_engine()
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with sessions() as db:
                saved = await modern_draft(db, "Native editor")
                identifier = saved["id"]
                await append_modern_entries(db, identifier, 1, [listener(), group()])
                revision = 2
                preview = await draft_editor.preview_saved_editor_document(
                    db, identifier, revision,
                    group_policies=[{"name": "vpn-egress", "strategy": "selector", "default": "wg-path"}],
                    routing_links=[{"name": "office-socks", "mode": "group", "group_name": "vpn-egress"}],
                )
                assert preview["revision"] == revision
                assert preview["inbounds"]["proxies"][0]["name"] == "office-socks"
                assert preview["document"]["groups"]["vpn-egress"]["type"] == "selector"
                before_save = await repository.saved_row(db, identifier)
                assert before_save["revision"] == revision and before_save["name"] == "Native editor"
                edited = deepcopy(preview["document"])
                edited["inbounds"]["office-socks"]["protocol"]["password"] = "rotated-synthetic-password"
                outcome = await draft_editor.update_saved_editor_document(
                    db, identifier, revision, name="Unified editor document",
                    protected_document=edited,
                    group_policies=[{"name": "vpn-egress", "strategy": "selector", "default": "wg-path"}],
                    routing_links=[{"name": "office-socks", "mode": "group", "group_name": "vpn-egress"}],
                )
                assert outcome["revision"] == 3
                assert outcome["name"] == "Unified editor document"
                row = await repository.saved_row(db, identifier)
                assert row["revision"] == 3 and row["name"] == "Unified editor document"
                assert "rotated-synthetic-password" not in row["encrypted_native_config"]
                actual = read_modern_entries(row["encrypted_native_config"])
                assert actual[0]["protocol"]["password"] == "rotated-synthetic-password"
                assert actual[0]["protocol"]["new_future_schema"] == listener()["protocol"]["new_future_schema"]
                assert actual[0]["rules"][0]["client_chain"] == "vpn-egress"
                assert actual[1]["type"] == "selector" and actual[1]["default"] == "wg-path"
                assert actual[1]["client_chains"] == group()["client_chains"]
                assert await repository.list_assignments(db, identifier) == []
                with pytest.raises(application.SavedConfigurationError, match="changed"):
                    await draft_editor.update_saved_editor_document(
                        db, identifier, revision, name="stale name", routing_links=[{
                            "name": "office-socks", "mode": "direct", "group_name": None,
                        }],
                    )
                unchanged = await draft_editor.update_saved_editor_document(db, identifier, 3)
                assert unchanged["unchanged"] and unchanged["revision"] == 3
                # Invalid second operation must not commit the first or rename.
                with pytest.raises(ValueError):
                    await draft_editor.update_saved_editor_document(
                        db, identifier, 3, name="should-not-commit",
                        group_policies=[{"name": "vpn-egress", "strategy": "round-robin", "default": None}],
                        routing_links=[{"name": "office-socks", "mode": "group", "group_name": "missing"}],
                    )
                after = await repository.saved_row(db, identifier)
                assert after["revision"] == 3 and after["name"] == "Unified editor document"
                assert json.dumps(read_modern_entries(after["encrypted_native_config"])) == json.dumps(actual)
                # Name-only edits retain native schema and advance once, not as multiple API saves.
                renamed = await draft_editor.update_saved_editor_document(db, identifier, 3, name="Renamed")
                assert renamed["revision"] == 4 and renamed["name"] == "Renamed"
        finally:
            await engine.dispose()

    asyncio.run(exercise())


def test_editor_document_previews_and_saves_all_typed_inbound_adapters_once(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    wg_key = lambda value: base64.b64encode(bytes([value]) * 32).decode()
    reality_key = lambda value: base64.urlsafe_b64encode(bytes([value]) * 32).decode().rstrip("=")
    original_wg_key = wg_key(2)
    original_reality_key = reality_key(4)
    entries = [
        listener(),
        managed_xhttp_entry("xhttp-in", "127.0.0.1", 31002, "/old"),
        new_wg_listener(name="wg-in", bind_host="127.0.0.1", port=31003,
                        private_key=original_wg_key, address="10.77.0.1/24",
                        peer_public_key=wg_key(3), peer_allowed_ip="10.77.0.2/32",
                        mtu=1408, amnezia=None),
        native_reality_entry(name="reality-in", bind_host="127.0.0.1", port=31004,
                             sni="edge.example.org", destination="edge.example.org:443",
                             private_key=original_reality_key, short_id="01020304",
                             vless_user_id="550e8400-e29b-41d4-a716-446655440000"),
    ]
    amnezia = {"version": "3.1", "s1": 1, "s2": 2, "h1": 11, "h2": 22, "h3": 33, "h4": 44}
    changes = [
        {"operation": "local_proxy_update", "name": "office-socks", "port": 31101,
         "username": "new-user", "password": "new-password"},
        {"operation": "xhttp_update", "name": "xhttp-in", "bind_host": "127.0.0.1", "port": 31102, "path": "/next"},
        {"operation": "wireguard_update", "name": "wg-in", "bind_host": "127.0.0.1", "port": 31103,
         "mtu": 1420, "amnezia": amnezia},
        {"operation": "wireguard_peer_create", "name": "wg-in", "public_key": wg_key(9),
         "allowed_ip": "10.77.0.3/32", "pre_shared_key": wg_key(10)},
        {"operation": "wireguard_peer_update", "name": "wg-in", "index": 0,
         "allowed_ip": "10.77.0.4/32", "pre_shared_key": wg_key(11)},
        {"operation": "wireguard_peer_remove", "name": "wg-in", "index": 1},
        {"operation": "reality_update", "name": "reality-in", "bind_host": "127.0.0.1", "port": 31104},
        {"operation": "local_proxy_create", "name": "local-mixed", "kind": "mixed", "port": 31105,
         "username": "mixed-user", "password": "mixed-password"},
        {"operation": "xhttp_create", "name": "xhttp-new", "bind_host": "127.0.0.1", "port": 31106, "path": "/new"},
        {"operation": "wireguard_create", "name": "wg-new", "bind_host": "127.0.0.1", "port": 31107,
         "mtu": 1408, "amnezia": None, "private_key": wg_key(5), "address": "10.78.0.1/24",
         "peer_public_key": wg_key(6), "peer_allowed_ip": "10.78.0.2/32", "peer_pre_shared_key": wg_key(7)},
        {"operation": "wireguard_peer_update", "name": "wg-new", "index": 0,
         "allowed_ip": "10.78.0.2/32", "clear_pre_shared_key": True},
        {"operation": "reality_create", "name": "reality-new", "bind_host": "127.0.0.1", "port": 31108,
         "sni": "new.example.org", "destination": "new.example.org:443", "private_key": reality_key(8),
         "short_id": "aabb", "vless_user_id": "550e8400-e29b-41d4-a716-446655440001"},
    ]

    async def exercise():
        engine = isolated_engine()
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with sessions() as db:
                saved = await modern_draft(db, "Typed inbound adapters")
                identifier = saved["id"]
                await append_modern_entries(db, identifier, 1, entries[:3])
                await append_modern_entries(db, identifier, 2, entries[3:])
                preview = await draft_editor.preview_saved_editor_document(db, identifier, 3, inbound_changes=changes)
                assert preview["revision"] == 3
                assert len(preview["inbounds"]["proxies"]) == 2
                assert len(preview["inbounds"]["xhttp"]) == 2
                assert len(preview["inbounds"]["wireguard"]) == 2
                assert len(preview["inbounds"]["reality"]) == 2
                targets = preview["document"]["inbounds"]["reality-new"]["protocol"]["reality_targets"]
                targets[0]["fields"]["short_ids"] = ["abcd"]
                target_change = {"operation": "reality_targets_update", "name": "reality-new", "targets": targets}
                body = EditorDocumentInput(expected_revision=3, inbound_changes=changes, entry_changes=[target_change])
                rendered = await preview_blazecore_editor_document(UUID(identifier), body, db, None, render=True)
                assert "abcd" not in str(rendered) and reality_key(8) not in str(rendered)
                source = await owner_editor_json(UUID(identifier), body, db=db)
                resolved = await owner_editor_json(UUID(identifier), body, render=True, db=db)
                assert reality_key(8) in str(source) and "new-password" in str(source)
                assert resolved == source
                assert rendered["revision"] == 3 and "wg-new" in rendered["document"]["inbounds"]
                edited = deepcopy(preview["document"])
                edited["inbounds"]["xhttp-in"]["protocol"]["path"] = "/from-json"
                layered = EditorDocumentInput(
                    expected_revision=3,
                    json_steps=[{"document": edited, "inbound_changes": changes}],
                    inbound_changes=[{"operation": "local_proxy_update", "name": "office-socks", "port": 31201}],
                )
                mixed = await preview_blazecore_editor_document(UUID(identifier), layered, db, None)
                assert mixed["document"]["inbounds"]["xhttp-in"]["protocol"]["path"] == "/from-json"
                assert any(proxy["address"] == "127.0.0.1:31201" for proxy in mixed["inbounds"]["proxies"])
                assert reality_key(8) not in str(mixed)
                assert "new-password" not in str(mixed)
                assert (await repository.saved_row(db, identifier))["revision"] == 3
                assert next(item for item in preview["inbounds"]["proxies"] if item["name"] == "office-socks")["address"] == "127.0.0.1:31101"
                assert next(item for item in preview["inbounds"]["xhttp"] if item["name"] == "xhttp-in")["path"] == "/next"
                assert next(item for item in preview["inbounds"]["wireguard"] if item["name"] == "wg-in")["mtu"] == 1420
                peer_inventory = next(item for item in preview["inbounds"]["wireguard_peers"] if item["name"] == "wg-in")
                assert peer_inventory["peer_count"] == 1
                assert peer_inventory["peers"] == [{
                    "index": 0, "allowed_ip": "10.77.0.4/32", "has_pre_shared_key": True,
                    "preset_fields": ["wg.peer_public_key", "wg.pre_shared_key"],
                }]
                assert next(item for item in preview["inbounds"]["reality"] if item["name"] == "reality-in")["port"] == 31104
                public = json.dumps({"entries": preview["document"], "inbounds": preview["inbounds"]})
                for secret in ("old-password", "new-password", original_wg_key, wg_key(5),
                               original_reality_key, reality_key(8), "mixed-password",
                               wg_key(7), wg_key(9), wg_key(10), wg_key(11)):
                    assert secret not in public
                before = await repository.saved_row(db, identifier)
                assert before["revision"] == 3
                saved_result = await draft_editor.update_saved_editor_document(
                    db, identifier, 3, inbound_changes=changes,
                    protected_document=preview["document"],
                )
                assert saved_result["revision"] == 4
                after = await repository.saved_row(db, identifier)
                actual = read_modern_entries(after["encrypted_native_config"])
                assert actual[0]["address"] == "127.0.0.1:31101"
                assert actual[0]["protocol"]["username"] == "new-user"
                assert actual[0]["protocol"]["new_future_schema"] == listener()["protocol"]["new_future_schema"]
                assert actual[0]["rules"] == listener()["rules"]
                assert actual[0]["protocol"]["password"] == "new-password"
                assert actual[1]["address"] == "127.0.0.1:31102" and actual[1]["protocol"]["path"] == "/next"
                assert actual[2]["protocol"]["private_key"] == original_wg_key
                assert actual[2]["protocol"]["mtu"] == 1420 and actual[2]["protocol"]["amnezia"] == amnezia
                assert actual[2]["protocol"]["peers"] == [{
                    "public_key": wg_key(3), "allowed_ips": ["10.77.0.4/32"],
                    "pre_shared_key": wg_key(11),
                }]
                assert actual[3]["protocol"]["reality_targets"]["edge.example.org"]["private_key"] == original_reality_key
                assert [item["name"] for item in actual[4:]] == ["local-mixed", "xhttp-new", "wg-new", "reality-new"]
                assert actual[6]["protocol"]["private_key"] == wg_key(5)
                assert "pre_shared_key" not in actual[6]["protocol"]["peers"][0]
                assert actual[7]["protocol"]["reality_targets"]["new.example.org"]["private_key"] == reality_key(8)
                assert (await db.execute(select(node_agent_blazecore_profiles))).all() == []
        finally:
            await engine.dispose()

    asyncio.run(exercise())


def test_editor_document_reassigns_routes_before_staging_native_group_removal(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def exercise():
        engine = isolated_engine()
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with sessions() as db:
                saved = await modern_draft(db, "Remove native group")
                identifier = saved["id"]
                await append_modern_entries(db, identifier, 1, [listener(), group()])
                linked = await draft_editor.update_saved_editor_document(
                    db, identifier, 2,
                    routing_links=[{"name": "office-socks", "mode": "group", "group_name": "vpn-egress"}],
                )
                assert linked["revision"] == 3
                changes = [{"operation": "native_entry_remove", "kind": "group", "name": "vpn-egress"}]
                with pytest.raises(ValueError, match="Reassign inbound routing references"):
                    await draft_editor.preview_saved_editor_document(db, identifier, 3, entry_changes=changes)
                preview = await draft_editor.preview_saved_editor_document(
                    db, identifier, 3,
                    routing_links=[{"name": "office-socks", "mode": "direct", "group_name": None}],
                    entry_changes=changes,
                )
                assert preview["revision"] == 3
                assert preview["routing_graph"]["groups"] == []
                assert preview["routing_graph"]["inbounds"][0]["mode"] == "direct"
                assert set(preview["document"]["inbounds"]) == {"office-socks"}
                assert not preview["document"].get("groups")
                before = await repository.saved_row(db, identifier)
                assert before["revision"] == 3
                outcome = await draft_editor.update_saved_editor_document(
                    db, identifier, 3,
                    routing_links=[{"name": "office-socks", "mode": "direct", "group_name": None}],
                    entry_changes=changes,
                    protected_document=preview["document"],
                )
                assert outcome["revision"] == 4
                actual = read_modern_entries((await repository.saved_row(db, identifier))["encrypted_native_config"])
                assert len(actual) == 1
                assert actual[0]["rules"][0]["client_chain"] == {"protocol": {"type": "direct"}}
                assert await repository.list_assignments(db, identifier) == []
        finally:
            await engine.dispose()

    asyncio.run(exercise())


def test_editor_document_stages_native_listener_removal_in_the_same_save(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def exercise():
        engine = isolated_engine()
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with sessions() as db:
                saved = await modern_draft(db, "Remove native listener")
                identifier = saved["id"]
                await append_modern_entries(db, identifier, 1, [listener(), group()])
                changes = [{"operation": "native_entry_remove", "kind": "listener", "name": "office-socks"}]
                preview = await draft_editor.preview_saved_editor_document(db, identifier, 2, entry_changes=changes)
                assert preview["inbounds"]["proxies"] == []
                assert preview["routing_graph"]["inbounds"] == []
                assert set(preview["document"]["groups"]) == {"vpn-egress"}
                assert not preview["document"]["inbounds"]
                before = await repository.saved_row(db, identifier)
                assert before["revision"] == 2
                outcome = await draft_editor.update_saved_editor_document(
                    db, identifier, 2, entry_changes=changes,
                    protected_document=preview["document"],
                )
                assert outcome["revision"] == 3
                actual = read_modern_entries((await repository.saved_row(db, identifier))["encrypted_native_config"])
                assert len(actual) == 1 and actual[0]["client_group"] == "vpn-egress"
        finally:
            await engine.dispose()

    asyncio.run(exercise())


def test_editor_document_native_append_and_replace_are_ordered_in_one_draft(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    with pytest.raises(ValidationError):
        EditorDocumentInput(expected_revision=1, entry_changes=[{
            "operation": "native_entries_append", "entries": [], "unexpected": True,
        }])
    async def exercise():
        engine = isolated_engine()
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with sessions() as db:
                saved = await modern_draft(db, "Native append replace Draft")
                identifier = saved["id"]
                appended = local_proxy_entry("new-native", "socks", 31991, "test-user", "synthetic-password")
                replacement = local_proxy_entry("new-native", "socks", 31992, "test-user", "synthetic-password")
                changes = [
                    {"operation": "native_entries_append", "entries": [appended]},
                    {"operation": "native_entry_replace", "kind": "listener",
                     "name": "new-native", "entry": replacement},
                ]
                with pytest.raises(ValueError, match="preserve its native identity"):
                    await draft_editor.preview_saved_editor_document(
                        db, identifier, 1, entry_changes=[{
                            "operation": "native_entry_replace", "kind": "listener",
                            "name": "new-native",
                            "entry": local_proxy_entry("different-name", "socks", 31992,
                                                       "test-user", "synthetic-password"),
                        }],
                    )
                preview = await draft_editor.preview_saved_editor_document(
                    db, identifier, 1, entry_changes=changes,
                )
                assert preview["revision"] == 1
                assert preview["inbounds"]["proxies"] == [{
                    "name": "new-native", "kind": "socks", "address": "127.0.0.1:31992",
                    "has_credentials": True,
                }]
                assert "synthetic-password" not in str(preview)
                assert (await repository.saved_row(db, identifier))["revision"] == 1
                updated = await draft_editor.update_saved_editor_document(
                    db, identifier, 1, entry_changes=changes,
                )
                assert updated["revision"] == 2
                entries = read_modern_entries((await repository.saved_row(db, identifier))["encrypted_native_config"])
                assert len(entries) == 1
                assert entries[0]["name"] == "new-native"
                assert entries[0]["address"] == "127.0.0.1:31992"
                assert entries[0]["protocol"]["username"] == "test-user"
                assert entries[0]["protocol"]["password"] == "synthetic-password"
        finally:
            await engine.dispose()

    asyncio.run(exercise())


def test_editor_document_http_adapter_reports_conflict_and_invalid_native_changes(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def exercise():
        engine = isolated_engine()
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with sessions() as db:
                saved = await modern_draft(db, "Router fixture")
                identifier = saved["id"]
                await append_modern_entries(db, identifier, 1, [listener(), group()])
                egress_public_key = base64.urlsafe_b64encode(bytes(range(32))).decode().rstrip("=")
                egress_user_id = "550e8400-e29b-41d4-a716-446655440000"
                body = EditorDocumentInput(expected_revision=2, name="Router saved", inbound_changes=[{
                    "operation": "local_proxy_create", "name": "preview-proxy", "kind": "socks",
                    "port": 31991, "username": "preview-user", "password": "preview-secret",
                }], egress_changes=[{
                    "operation": "egress_group_create", "name": "extra-egress", "path_name": "edge",
                    "hops": [{"protocol": "reality", "endpoint": "edge.example.org:443",
                              "public_key": egress_public_key, "sni": "edge.example.org",
                              "user_id": egress_user_id}],
                }], anti_dpi_changes=[
                    {"operation": "anti_dpi_profile_create", "name": "tls-http",
                     "strategy": "tls_record_split", "options": {"record_split_offsets": [4]}},
                    {"operation": "anti_dpi_automatic_set", "inbound": "office-socks",
                     "target": "https://probe.example.org/health", "profiles": ["tls-http"],
                     "transport": "https", "fallback": "tls-http"},
                ], entry_changes=[{
                    "operation": "native_entry_remove", "kind": "group", "name": "vpn-egress",
                }])
                preview = await preview_blazecore_editor_document(UUID(identifier), body, db, None)
                assert preview["revision"] == 2
                assert preview["inbounds"]["proxies"][-1]["name"] == "preview-proxy"
                assert [item["name"] for item in preview["routing_graph"]["groups"]] == ["extra-egress"]
                assert [item["name"] for item in preview["anti_dpi"]["profiles"]] == ["tls-http"]
                assert preview["anti_dpi"]["automatic"] == [{
                    "inbound": "office-socks", "transport": "https", "profiles": ["tls-http"],
                }]
                assert "preview-secret" not in str(preview)
                assert "probe.example.org" not in str(preview)
                assert egress_public_key not in str(preview) and egress_user_id not in str(preview)
                unchanged_row = await repository.saved_row(db, identifier)
                assert unchanged_row["revision"] == 2 and unchanged_row["name"] == "Router fixture"
                changed = await save_blazecore_editor_document(UUID(identifier), body, db, None)
                assert changed["revision"] == 3 and changed["name"] == "Router saved"
                persisted = read_modern_entries((await repository.saved_row(db, identifier))["encrypted_native_config"])
                assert [item.get("name") or item.get("client_group") for item in persisted] == [
                    None, "office-socks", "preview-proxy", "extra-egress",
                ]
                with pytest.raises(HTTPException) as stale:
                    await save_blazecore_editor_document(
                        UUID(identifier), EditorDocumentInput(expected_revision=2, name="Stale"), db, None,
                    )
                assert stale.value.status_code == 409
                with pytest.raises(HTTPException) as invalid:
                    await save_blazecore_editor_document(
                        UUID(identifier), EditorDocumentInput(
                            expected_revision=3, protected_document={"version": 1, "inbounds": {"unrelated": {}}},
                        ), db, None,
                    )
                assert invalid.value.status_code == 422
                after = await repository.saved_row(db, identifier)
                assert after["revision"] == 3 and after["name"] == "Router saved"
        finally:
            await engine.dispose()

    asyncio.run(exercise())
