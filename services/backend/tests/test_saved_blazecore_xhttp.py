"""Saved native packet-up XHTTP/VLESS editor: encryption, CAS and isolation."""

import asyncio
import json
from types import SimpleNamespace
from uuid import UUID

import pytest
from cryptography.fernet import Fernet
from pydantic import ValidationError
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.blazecore_apply.adapters import BackendProfiles
from app.blazecore_apply.domain import ApplyConflict
from app.blazecore_native_gate.adapters.document import (
    BlazeDocumentEditorInput,
    BlazeNativeEditorInput,
    decode_native_entries,
)
from app.blazecore_xhttp.adapters import XHTTPPublication, encode_xhttp_publications
from app.core_configs_catalog.adapters import editor as application, inbound_queries, repository
from app.core_configs_catalog.domain import (
    editable_managed_xhttp,
    managed_xhttp_entry,
    public_managed_xhttp,
    update_managed_xhttp_entry,
)
from app.db.base import Base
from app.db.models import blazecore_saved_configs, node_agent_blazecore_profiles
from app.routers.saved_core_configs import (
    EditorXhttpCreate,
    EditorXhttpUpdate,
    NewManagedXhttpInput,
    UpdateManagedXhttpInput,
)
from app.tls_material.adapters.vault import encrypt_private_key


def test_managed_xhttp_is_private_and_validates_node_contract():
    entry = managed_xhttp_entry("private-up", "10.20.30.40", 29351, "/up")
    assert BlazeNativeEditorInput(
        expected_generation=1, expected_revision=0, entries=[entry],
    ).entries == [entry]
    assert entry["protocol"]["protocol"]["managed_users"] is True
    assert entry["protocol"]["mode"] == "packet-up"
    assert entry["protocol"]["protocol"]["decryption"] == "none"
    assert entry["address"] == "10.20.30.40:29351"
    for invalid in ("0.0.0.0", "8.8.8.8", "169.254.1.1", "192.0.2.1", "::1"):
        with pytest.raises(ValueError, match="private IPv4"):
            managed_xhttp_entry("private-up", invalid, 29351, "/up")
    for path in ("up", "//proxy", "/?key=secret", "/#fragment", "/foo\nbar", "/with space"):
        with pytest.raises(ValueError, match="path"):
            managed_xhttp_entry("private-up", "127.0.0.1", 29351, path)
    with pytest.raises(ValueError, match="port"):
        managed_xhttp_entry("private-up", "127.0.0.1", 443, "/up")
    with pytest.raises(ValueError, match="name"):
        managed_xhttp_entry("waylane-admin", "127.0.0.1", 29351, "/up")
    with pytest.raises(ValidationError):
        NewManagedXhttpInput(expected_revision=1, name="private-up", bind_host="127.0.0.1",
                             port="29351", path="/up")
    with pytest.raises(ValidationError):
        UpdateManagedXhttpInput(expected_revision=1, bind_host="127.0.0.1",
                                port=29351, path="/up", arbitrary=True)


@pytest.mark.parametrize("name", ["_edge", "Москва", "x" * 65, "x" * 128])
def test_existing_xhttp_names_survive_assignment_edit_and_restore(name):
    listener = managed_xhttp_entry("edge", "127.0.0.1", 29351, "/up")
    listener["name"] = name
    revision = {"expected_generation": 3, "expected_revision": 1}
    original = BlazeDocumentEditorInput(**revision, entries=[listener])
    edit = EditorXhttpUpdate(operation="xhttp_update", name=name, bind_host="127.0.0.1", port=29351, path="/new")
    updated = update_managed_xhttp_entry(original.entries, **edit.model_dump(exclude={"operation"}))
    assert BlazeDocumentEditorInput(**revision, entries=updated).entries[0]["name"] == name
    assert BlazeDocumentEditorInput(**revision, entries=original.entries).entries[0] == listener


@pytest.mark.parametrize("legacy_name", ["xhttp packet-up 1", "_edge", "Москва", "x" * 65])
def test_checked_apply_rejects_nonportable_managed_xhttp_tags(legacy_name):
    entry = managed_xhttp_entry("xhttp-packet-up-1", "127.0.0.1", 29351, "/up")
    entry["name"] = legacy_name
    # Historical documents remain readable/editable; checked apply must fail
    # before dispatching a profile the Node will reject as invalid_profile.
    legacy = BlazeDocumentEditorInput(expected_generation=3, expected_revision=1, entries=[entry])
    assert legacy.entries[0]["name"] == legacy_name
    with pytest.raises(ApplyConflict, match="portable tag"):
        asyncio.run(BackendProfiles(None).candidate(None, legacy.entries, 0))


def test_checked_apply_accepts_portable_dev_xhttp_tag(monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def billing_disabled(_db, *, lock):
        assert lock
        return SimpleNamespace(enabled=False)

    monkeypatch.setattr("app.blazecore_apply.adapters.read_blazecore_traffic_accounting", billing_disabled)
    entry = managed_xhttp_entry("xhttp-packet-up-1", "127.0.0.1", 29351, "/uploadFile1")
    entry["protocol"].update(noSSEHeader=True, uplinkHTTPMethod="GET", sessionIDKey="X-Upload-Token",
                             sessionIDPlacement="header", seqKey="chunk_id", seqPlacement="query")
    prepared = asyncio.run(BackendProfiles(None).candidate(None, [entry], 0))
    inbound = prepared["document"]["inbounds"]["xhttp-packet-up-1"]
    assert inbound["protocol"] == entry["protocol"]
    assert inbound["routing"] == "xhttp-packet-up-1"


@pytest.mark.parametrize("model,extra", [(NewManagedXhttpInput, {"expected_revision": 1}),
                                         (EditorXhttpCreate, {"operation": "xhttp_create"})])
def test_new_xhttp_tags_share_a_portable_contract(model, extra):
    kwargs = dict(bind_host="127.0.0.1", port=29351, path="/up", **extra)
    schema = model.model_json_schema()["properties"]["name"]
    assert schema["minLength"] == 1 and schema["maxLength"] == 64
    assert schema["pattern"] == r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$"
    assert schema["not"]["pattern"] == "^(waylane-|wl-inline-)"
    for name in ("_edge", "Москва", "x" * 65, "waylane-test", "wl-inline-test", "bad/name"):
        with pytest.raises(ValidationError):
            model(name=name, **kwargs)
        with pytest.raises(ValueError):
            managed_xhttp_entry(name, "127.0.0.1", 29351, "/up")
    for name in ("a", "1a-._", "x" * 64):
        assert model(name=name, **kwargs).name == name
        assert managed_xhttp_entry(name, "127.0.0.1", 29351, "/up")["name"] == name


def test_saved_xhttp_projections_keep_private_decryption_hidden():
    entry = managed_xhttp_entry("private-up", "10.20.30.40", 29351, "/up")
    entry["protocol"]["protocol"]["decryption"] = "sensitive-private-mlkem-key"
    public = public_managed_xhttp([entry])
    assert public == [{"name": "private-up", "bind_host": "10.20.30.40",
                       "port": 29351, "path": "/up", "has_private_decryption": True}]
    assert "sensitive-private-mlkem-key" not in str(public)


def test_typed_xhttp_does_not_claim_unmanaged_or_quic_native_listeners():
    entry = managed_xhttp_entry("private-up", "10.20.30.40", 29351, "/up")
    quic = {**entry, "transport": "quic", "quic_settings": {"cert": "synthetic-cert"}}
    unmanaged = {**entry, "protocol": {**entry["protocol"], "protocol": {
        "type": "vless", "managed_users": False,
    }}}
    assert editable_managed_xhttp(entry)
    assert not editable_managed_xhttp(quic)
    assert not editable_managed_xhttp(unmanaged)
    assert public_managed_xhttp([quic, unmanaged]) == []


def test_saved_managed_xhttp_cas_and_preserved_publications(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def exercise():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'xhttp.db'}")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with sessions() as db:
                saved = await application.create_saved_configuration(db, "Standalone XHTTP")
                document_id = saved["id"]
                await application.add_local_proxy(db, document_id, 1, "local-socks", "socks",
                                                  32851, "user-qa", "protected-qa-secret")
                changed = await application.add_managed_xhttp(
                    db, document_id, 2, "private-up", "10.20.30.40", 29351, "/up",
                )
                assert changed["revision"] == 3
                assert changed["native_summary"]["listener_count"] == 2
                # A direct editor URL resolves safely even if the global list is paginated.
                from app.routers.saved_core_configs import get_blazecore_config
                direct = await get_blazecore_config(UUID(document_id), db)
                assert direct["id"] == document_id and direct["revision"] == 3
                assert "encrypted_native_config" not in direct
                assert "encrypted_xhttp_publications" not in direct
                assert "protected-qa-secret" not in str(direct)
                visible = await inbound_queries.list_managed_xhttp_editor(db, document_id)
                visible = await inbound_queries.list_managed_xhttp_editor(db, document_id)
                assert visible["revision"] == 3
                assert visible["items"][0]["path"] == "/up"
                assert "protected-qa-secret" not in str(visible)
                with pytest.raises(application.SavedConfigurationError, match="changed"):
                    await application.update_managed_xhttp(
                        db, document_id, 2, "private-up", "127.0.0.1", 29351, "/next",
                    )
                with pytest.raises(ValueError, match="conflicting"):
                    await application.add_managed_xhttp(
                        db, document_id, 3, "new", "127.0.0.1", 32851, "/up",
                    )
                await db.rollback()
                # Imported native REALITY/TLS data is outside this typed editor.
                # Saving XHTTP must preserve its private key and entire entry unchanged.
                foreign = {
                    "name": "existing-reality", "address": "0.0.0.0:29550",
                    "protocol": {"type": "tls", "reality_targets": {
                        "edge.example.org": {
                            "private_key": "synthetic-reality-private", "short_ids": ["01020304"],
                            "dest": "edge.example.org:443",
                            "protocol": {"type": "vless", "user_id": "550e8400-e29b-41d4-a716-446655440000"},
                        },
                    }},
                }
                current = await repository.saved_row(db, document_id)
                imported = decode_native_entries(current["encrypted_native_config"])
                imported.append(foreign)
                await db.execute(update(blazecore_saved_configs).where(
                    blazecore_saved_configs.c.id == document_id,
                ).values(encrypted_native_config=encrypt_private_key(json.dumps(imported))))
                await db.commit()
                publication = XHTTPPublication(
                    name="private-up", public_host="edge.example.test", public_port=443,
                    tls_sni="edge.example.test", http_host="edge.example.test",
                    ingress_owner="isolated-qa", client_encryption="none", enabled=False,
                )
                encrypted_publication = encode_xhttp_publications([publication])
                await db.execute(update(blazecore_saved_configs).where(
                    blazecore_saved_configs.c.id == document_id,
                ).values(encrypted_xhttp_publications=encrypted_publication))
                await db.commit()
                renamed = await application.update_managed_xhttp(
                    db, document_id, 3, "private-up", "127.0.0.1", 29352, "/new-up",
                )
                assert renamed["revision"] == 4
                row = await repository.saved_row(db, document_id)
                assert row["encrypted_xhttp_publications"] == encrypted_publication
                assert "protected-qa-secret" not in json.dumps(row, default=str)
                entries = decode_native_entries(row["encrypted_native_config"])
                assert entries[0]["name"] == "local-socks"
                assert entries[0]["protocol"]["password"] == "protected-qa-secret"
                assert entries[1]["address"] == "127.0.0.1:29352"
                assert entries[1]["protocol"]["path"] == "/new-up"
                assert entries[2] == foreign
                assert row["native_summary"]["listener_count"] == 3
                assert "synthetic-reality-private" not in str(await inbound_queries.list_managed_xhttp_editor(db, document_id))
                assert (await db.execute(select(node_agent_blazecore_profiles))).all() == []
                with pytest.raises(application.SavedConfigurationError, match="not found"):
                    await application.update_managed_xhttp(
                        db, document_id, 4, "local-socks", "127.0.0.1", 29353, "/up",
                    )
        finally:
            await engine.dispose()

    asyncio.run(exercise())
