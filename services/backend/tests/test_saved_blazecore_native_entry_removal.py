"""Completed native listener/group lifecycle without secret readback or Node apply."""

import asyncio
import base64
from copy import deepcopy

import pytest
from cryptography.fernet import Fernet
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.composable_presets import adapters as presets
from app.core_configs_catalog.adapters import editor as cores, repository as saved_repository
from app.core_configs_catalog.domain import (
    linked_native_route,
    local_proxy_entry,
    remove_native_operator_entry,
)
from app.core_configs_catalog.domain.egress import create_native_egress_group
from app.core_editor_draft import adapters as draft_editor
from app.db.base import Base
from app.routers import core_catalog_fields_http as native_fields
from tests.core_editor_fixtures import modern_draft, read_modern_entries


def wg_hop() -> dict:
    return {
        "protocol": "wireguard", "endpoint": "vpn.example.org:51820",
        "private_key": base64.b64encode(bytes([3]) * 32).decode(),
        "peer_public_key": base64.b64encode(bytes([4]) * 32).decode(),
        "address": "10.20.30.2/32", "allowed_ip": "0.0.0.0/0",
        "mtu": 1408, "keepalive": 25, "amnezia": None,
    }


def source_entries() -> list[dict]:
    groups = create_native_egress_group([], name="vpn-egress", path_name="edge", hops=[wg_hop()])
    listener = local_proxy_entry("office", "socks", 31443, "synthetic-user", "synthetic-password")
    return [listener, *groups]


def test_native_removal_deletes_only_selected_entry_and_rejects_referenced_group():
    original = source_entries()
    linked = linked_native_route(original, "office", "group", "vpn-egress")
    with pytest.raises(ValueError, match="Reassign inbound routing"):
        remove_native_operator_entry(linked, kind="group", name="vpn-egress")
    assert linked[1] == original[1]
    unlinked = linked_native_route(linked, "office", "direct", None)
    without_group = remove_native_operator_entry(unlinked, kind="group", name="vpn-egress")
    assert without_group == [unlinked[0]]
    without_listener = remove_native_operator_entry(original, kind="listener", name="office")
    assert without_listener == original[1:]
    assert without_listener[0]["client_chains"][0]["chain"][0]["protocol"]["private_key"] == wg_hop()["private_key"]
    assert remove_native_operator_entry(without_listener, kind="group", name="vpn-egress") == []
    assert original == source_entries()
    for kind, name in (("listener", "missing"), ("group", "office"), ("pem", "office")):
        with pytest.raises(ValueError):
            remove_native_operator_entry(original, kind=kind, name=name)
    duplicate = deepcopy(original)
    duplicate.insert(0, deepcopy(original[0]))
    with pytest.raises(ValueError, match="ambiguous"):
        remove_native_operator_entry(duplicate, kind="listener", name="office")
    nested = deepcopy(linked)
    nested[0]["rules"] = [{"conditions": {"any_destination": True},
                           "action": "allow", "client_chains": ["vpn-egress"]}]
    with pytest.raises(ValueError, match="Reassign"):
        remove_native_operator_entry(nested, kind="group", name="vpn-egress")


def test_saved_native_deletion_handles_revision_refs_encryption_and_node_separation(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def exercise():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'native-lifecycle.db'}")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with sessions() as db:
                saved = await modern_draft(db, "Native lifecycle")
                identifier = saved["id"]
                written = await native_fields.append_saved_native_entries(db, identifier, 1, source_entries())
                assert written["revision"] == 2
                routed = await draft_editor.update_saved_editor_document(db, identifier, 2, routing_links=[
                    {"name": "office", "mode": "group", "group_name": "vpn-egress"},
                ])
                assert routed["revision"] == 3
                with pytest.raises(ValueError, match="Reassign"):
                    await native_fields.remove_saved_native_entry(db, identifier, 3, "group", "vpn-egress")
                with pytest.raises(cores.SavedConfigurationError, match="changed"):
                    await native_fields.remove_saved_native_entry(db, identifier, 2, "listener", "office")
                removed = await native_fields.remove_saved_native_entry(db, identifier, 3, "listener", "office")
                assert removed["revision"] == 4
                assert removed["native_summary"]["listener_count"] == 0
                row = await saved_repository.saved_row(db, identifier)
                assert "synthetic-password" not in row["encrypted_native_config"]
                assert len(read_modern_entries(row["encrypted_native_config"])) == 1
                assert (await saved_repository.list_assignments(db, identifier)) == []
                empty = await native_fields.remove_saved_native_entry(db, identifier, 4, "group", "vpn-egress")
                assert empty["revision"] == 5
                assert empty["native_summary"]["groups"] == []
                assert read_modern_entries((await saved_repository.saved_row(db, identifier))["encrypted_native_config"]) == []
                with pytest.raises(cores.SavedConfigurationError, match="changed"):
                    await native_fields.remove_saved_native_entry(db, identifier, 4, "group", "vpn-egress")
        finally:
            await engine.dispose()

    asyncio.run(exercise())


def test_bound_native_listener_cannot_be_removed_without_detaching_block(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def exercise():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'protected-delete.db'}")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with sessions() as db:
                saved = await modern_draft(db, "Protected entry lifecycle")
                identifier = saved["id"]
                await native_fields.append_saved_native_entries(db, identifier, 1, [source_entries()[0]])
                block = await presets.create_block(db, engine="blazecore", kind="secret-field",
                                                   name="One shared credential", document="new-password")
                from app.core_catalog_bindings.adapters import attach, detach
                bound = await attach(db, identifier, 2, block["id"], 1, pin=False,
                                     insertion_mode="replace", target_pointer="/0/protocol/password")
                assert bound["core_revision"] == 3
                with pytest.raises(cores.SavedConfigurationError, match="Protected preset target"):
                    await draft_editor.preview_saved_editor_document(db, identifier, 3, entry_changes=[{
                        "operation": "native_entry_remove", "kind": "listener", "name": "office",
                    }])
                with pytest.raises(cores.SavedConfigurationError, match="Protected preset target"):
                    await native_fields.remove_saved_native_entry(db, identifier, 3, "listener", "office")
                await db.rollback()
                changed = await detach(db, identifier, 3, block["id"])
                assert changed["revision"] == 4
                result = await native_fields.remove_saved_native_entry(db, identifier, 4, "listener", "office")
                assert result["revision"] == 5
                assert read_modern_entries((await saved_repository.saved_row(db, identifier))["encrypted_native_config"]) == []
        finally:
            await engine.dispose()

    asyncio.run(exercise())
