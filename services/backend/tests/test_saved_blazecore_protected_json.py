"""Write-only JSON round-trip preserves unknown native options and sealed credentials."""

import asyncio
import base64
import json
from copy import deepcopy
from uuid import uuid4

import pytest
from cryptography.fernet import Fernet
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.composable_presets import application as presets
from app.core_configs_catalog import application as cores, repository as saved_repository
from app.core_configs_catalog.native_json_view import (
    MARKER,
    NativeJsonEditError,
    apply_protected_json_document,
    protected_json_document,
)
from app.core_configs_catalog.preset_bindings import attach, compiled_saved_entries
from app.db.base import Base
from app.node_blazecore_native import decode_native_entries
from app.routers.saved_core_configs import ProtectedNativeJsonInput


def wireguard_key(seed: int) -> str:
    return base64.b64encode(bytes([seed]) * 32).decode()


def listener() -> dict:
    return {
        "name": "office-socks", "address": "127.0.0.1:31678", "transport": "tcp",
        "protocol": {
            "type": "socks", "username": "synthetic-user", "password": "synthetic-private-password",
            "new_future_schema": {"nested": "unknown-sensitive-value"},
        },
        "rules": [{"conditions": {"any_destination": True}, "action": "allow",
                   "client_chain": {"protocol": {"type": "direct"}}}],
    }


def group() -> dict:
    return {
        "client_group": "vpn-egress", "type": "round-robin",
        "client_chains": [{"chain": [{
            "name": "wg-path", "address": "vpn.example.org:51820",
            "protocol": {"type": "wireguard", "traffic": "raw_ip", "private_key": wireguard_key(2),
                         "public_key": wireguard_key(3), "addresses": ["10.77.0.2/32"],
                         "allowed_ips": ["0.0.0.0/0"], "mtu": 1408,
                         "persistent_keepalive": 25,
                         "amnezia": {"version": "3.1", "s1": 12, "s2": 24,
                                     "h1": 101, "h2": 201, "h3": 301, "h4": 401},
                         "another_future_field": "unknown-future-secret"},
        }]}],
    }


def test_guarded_document_projects_known_fields_and_never_secret_values(monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    source = [listener(), group()]
    result = protected_json_document(source, str(uuid4()), 12)
    payload = json.dumps(result)
    assert len(result) == 2
    assert result[0]["name"] == "office-socks"
    assert result[0]["protocol"]["type"] == "socks"
    assert result[0]["protocol"]["password"].keys() == {MARKER}
    assert result[1]["client_chains"][0]["chain"][0]["protocol"]["mtu"] == 1408
    assert result[1]["client_chains"][0]["chain"][0]["protocol"]["private_key"].keys() == {MARKER}
    assert result[1]["client_chains"][0]["chain"][0]["protocol"]["addresses"][0].keys() == {MARKER}
    for private in ("synthetic-private-password", "synthetic-user", "unknown-sensitive-value",
                    "unknown-future-secret", "vpn.example.org:51820", wireguard_key(2), wireguard_key(3)):
        assert private not in payload
    assert "another_future_field" not in payload
    assert "new_future_schema" not in payload
    assert "rules" not in result[0]


def test_guarded_json_edits_only_existing_fields_and_preserves_every_unknown_value(monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    source = [listener(), group()]
    identifier = str(uuid4())
    view = protected_json_document(source, identifier, 3)
    edited = deepcopy(view)
    edited[0]["protocol"]["password"] = "new-password-from-operator"
    edited[1]["client_chains"][0]["chain"][0]["address"] = "next.example.org:51821"
    wg = edited[1]["client_chains"][0]["chain"][0]["protocol"]
    wg["mtu"] = 1280
    wg["addresses"][0] = "10.77.0.3/32"
    wg["amnezia"]["h1"] = 1001
    updated = apply_protected_json_document(source, edited, identifier, 3)
    assert source[0]["protocol"]["password"] == "synthetic-private-password"
    assert updated[0]["protocol"]["password"] == "new-password-from-operator"
    assert updated[0]["protocol"]["new_future_schema"] == source[0]["protocol"]["new_future_schema"]
    hop = updated[1]["client_chains"][0]["chain"][0]
    assert hop["address"] == "next.example.org:51821"
    assert hop["protocol"]["mtu"] == 1280
    assert hop["protocol"]["addresses"] == ["10.77.0.3/32"]
    assert hop["protocol"]["amnezia"]["h1"] == 1001
    assert hop["protocol"]["another_future_field"] == "unknown-future-secret"
    assert hop["protocol"]["private_key"] == wireguard_key(2)
    assert hop["protocol"]["public_key"] == wireguard_key(3)
    assert apply_protected_json_document(source, view, identifier, 3) == source


def test_guarded_json_denies_modified_markers_reordering_and_unknown_keys(monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    source = [listener(), group()]
    identifier = str(uuid4())
    view = protected_json_document(source, identifier, 1)
    trials = []
    edited = deepcopy(view)
    edited[0]["protocol"]["password"] = deepcopy(edited[0]["protocol"]["username"])
    trials.append(edited)
    edited = deepcopy(view)
    edited.reverse()
    trials.append(edited)
    edited = deepcopy(view)
    edited[0]["name"] = "forged-new-name"
    trials.append(edited)
    edited = deepcopy(view)
    edited[1]["client_chains"][0]["chain"][0]["protocol"]["type"] = "reality"
    trials.append(edited)
    edited = deepcopy(view)
    edited[0]["protocol"]["new_future_schema"] = "forged-secret"
    trials.append(edited)
    edited = deepcopy(view)
    edited[1]["client_chains"][0]["chain"].append(deepcopy(edited[1]["client_chains"][0]["chain"][0]))
    trials.append(edited)
    edited = deepcopy(view)
    edited[0]["protocol"]["password"] = {MARKER: "fake"}
    trials.append(edited)
    edited = deepcopy(view)
    edited[1]["client_chains"][0]["chain"][0]["protocol"]["public_key"] = "A" * 43
    trials.append(edited)
    edited = deepcopy(view)
    edited[1]["client_chains"][0]["chain"][0]["protocol"]["amnezia"]["h2"] = 1001
    edited[1]["client_chains"][0]["chain"][0]["protocol"]["amnezia"]["h1"] = 1001
    trials.append(edited)
    edited = deepcopy(view)
    edited[1]["client_chains"][0]["chain"][0]["protocol"]["addresses"][0] = "10.77.0.999/24"
    trials.append(edited)
    for malicious in trials:
        with pytest.raises(NativeJsonEditError):
            apply_protected_json_document(source, malicious, identifier, 1)
    with pytest.raises(NativeJsonEditError):
        apply_protected_json_document(source, view, identifier, 0)
    with pytest.raises(ValidationError):
        ProtectedNativeJsonInput(expected_revision="1", entries=view)
    with pytest.raises(ValidationError):
        ProtectedNativeJsonInput(expected_revision=1, entries={"not": "an-array"})


def test_guarded_saved_core_json_revisioned_and_bound_preset_is_not_overwritten(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def exercise():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'guarded-json.db'}")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with sessions() as db:
                saved = await cores.create_saved_configuration(db, "Native guarded JSON")
                identifier = saved["id"]
                await cores.append_saved_native_entries(db, identifier, 1, [listener(), group()])
                view = await cores.list_saved_protected_json(db, identifier)
                assert view["revision"] == 2
                assert view["mode"] == "protected-json"
                assert "synthetic-private-password" not in json.dumps(view)
                unchanged = await cores.update_saved_protected_json(db, identifier, 2, view["entries"])
                assert unchanged == {"id": identifier, "revision": 2, "unchanged": True}
                edited = deepcopy(view["entries"])
                edited[0]["protocol"]["password"] = "new-synthetic-password"
                updated = await cores.update_saved_protected_json(db, identifier, 2, edited)
                assert updated["revision"] == 3
                with pytest.raises(cores.SavedConfigurationError, match="changed"):
                    await cores.update_saved_protected_json(db, identifier, 2, edited)
                row = await saved_repository.saved_row(db, identifier)
                assert "new-synthetic-password" not in row["encrypted_native_config"]
                assert "unknown-future-secret" not in row["encrypted_native_config"]
                data = decode_native_entries(row["encrypted_native_config"])
                assert data[0]["protocol"]["password"] == "new-synthetic-password"
                assert data[1]["client_chains"][0]["chain"][0]["protocol"]["another_future_field"] == "unknown-future-secret"
                block = await presets.create_block(db, engine="blazecore", kind="secret-field",
                                                   name="Shared proxy", document="from-protected-block")
                await attach(db, identifier, 3, block["id"], 1, pin=False,
                             insertion_mode="replace", target_pointer="/0/protocol/password")
                snapshot = await cores.list_saved_protected_json(db, identifier)
                edited = deepcopy(snapshot["entries"])
                edited[0]["protocol"]["password"] = "illegal-direct-overwrite"
                with pytest.raises(cores.SavedConfigurationError, match="Protected preset target"):
                    await cores.update_saved_protected_json(db, identifier, 4, edited)
                await db.rollback()
                row = await saved_repository.saved_row(db, identifier)
                private = await compiled_saved_entries(db, row)
                assert private[0]["protocol"]["password"] == "from-protected-block"
                assert await saved_repository.list_assignments(db, identifier) == []
        finally:
            await engine.dispose()

    asyncio.run(exercise())
