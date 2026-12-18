"""Native block↔Core references are secret-free, revisioned and independently applied."""

import asyncio
import json
from uuid import uuid4

import pytest
from cryptography.fernet import Fernet
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.composable_presets import adapters as presets
from app.composable_presets.domain import PresetConflict
from app.core_catalog_bindings.adapters import attach, detach, list_saved_bindings, preview_attach
from app.core_catalog_records.adapters import saved_catalog
from app.core_configs_catalog.adapters import editor as cores, repository as saved_repository
from app.core_configs_catalog.adapters.preset_bindings import BindingConflict, compiled_saved_entries
from app.db.base import Base
from app.routers import core_catalog_fields_http as native_fields
from app.routers.saved_core_preset_workspace_http import PresetBindingAttachInput
from tests.core_editor_fixtures import modern_draft, read_modern_entries


def listener():
    return {
        "name": "linked-proxy", "address": "127.0.0.1:31678", "transport": "tcp",
        "protocol": {"type": "socks", "username": "synthetic-user", "password": "synthetic-secret"},
        "rules": [{"conditions": {"any_destination": True}, "action": "allow",
                   "client_chain": {"protocol": {"type": "direct"}}}],
    }


def test_bindings_do_not_expose_secret_and_can_compile_only_during_explicit_assign(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def exercise():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'bindings.db'}")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with sessions() as db:
                saved = await modern_draft(db, "Core with references")
                identifier = saved["id"]
                # Backend owns and validates compatibility of the entire native fragment.
                block = await presets.create_block(db, engine="blazecore", kind="native.listener",
                                                   name="Reusable Native Proxy", document=listener())
                wrong_engine = await presets.create_block(db, engine="xray", kind="native.listener",
                                                          name="Xray-only", document=listener())
                wrong_kind = await presets.create_block(db, engine="any", kind="proxy-users",
                                                        name="Accounts", document={"secret": "synthetic"})
                listing = await list_saved_bindings(db, identifier)
                candidates = {c["id"]: c for c in listing["candidates"]}
                assert candidates[block["id"]]["compatible"] is True
                assert candidates[wrong_engine["id"]]["reason"] == "engine_mismatch"
                assert candidates[wrong_kind["id"]]["reason"] == "unsupported_kind"
                assert candidates[block["id"]]["value_shape"] == "object"
                assert candidates[wrong_kind["id"]]["value_shape"] == "object"
                assert "synthetic-secret" not in json.dumps(listing)
                preview = await preview_attach(db, identifier, 1, block["id"], 1)
                assert preview["added_entries"] == [{"name": "linked-proxy", "kind": "listener"}]
                assert "synthetic-secret" not in json.dumps(preview)
                assert preview["runtime_state"] == "not_queued"
                with pytest.raises(ValueError, match="incompatible"):
                    await preview_attach(db, identifier, 1, wrong_engine["id"], 1)
                with pytest.raises(ValueError, match="incompatible"):
                    await preview_attach(db, identifier, 1, wrong_kind["id"], 1)
                result = await attach(db, identifier, 1, block["id"], 1, pin=False)
                assert result["core_revision"] == 2 and result["pinned_revision"] is None
                with pytest.raises(BindingConflict):
                    await attach(db, identifier, 1, block["id"], 1, pin=True)
                source = await saved_repository.saved_row(db, identifier)
                assert source["revision"] == 2
                assert read_modern_entries(source["encrypted_native_config"]) == []
                assert "synthetic-secret" not in json.dumps(source, default=str)
                visible = await list_saved_bindings(db, identifier)
                assert len(visible["bindings"]) == 1
                assert visible["bindings"][0]["pinned_revision"] is None
                assert "synthetic-secret" not in json.dumps(visible)

                # The only place the protected material is resolved is trusted Backend Node admission.
                material = await compiled_saved_entries(db, source, document_v1=True)
                assert material == [listener()]
                from app.blazecore_native_gate.adapters.document import BlazeNativeEditorInput
                assert BlazeNativeEditorInput(expected_generation=1, expected_revision=0, entries=material).entries == material
                captured = {}
                async def fake_apply(_db, node_uuid, body, **kwargs):
                    captured.update(node_uuid=node_uuid, entries=body.entries,
                                    config_id=kwargs["source_config_id"], revision=kwargs["source_config_revision"])
                    return {"revision": 9, "status": "pending"}
                from app.blazecore_native_gate import adapters

                monkeypatch.setattr(adapters, "set_native_editor", fake_apply)
                from app.core_configs_catalog.adapters import apply_plan

                async def checked_receipt(*args):
                    return {"status": "ready", "mode": "swap"}

                monkeypatch.setattr(apply_plan, "lookup", checked_receipt)
                node_id = str(uuid4())
                response = await cores.apply_saved_configuration(db, node_id, identifier,
                    expected_generation=1, expected_profile_revision=0, expected_config_revision=2, operation_id=str(uuid4()))
                assert response == {"revision": 9, "status": "pending"}
                assert captured == {"node_uuid": node_id, "entries": [listener()],
                                    "config_id": identifier, "revision": 2}
                assert await saved_repository.list_assignments(db, identifier) == []

                # Dependencies have reverse impact across the native saved document.
                impact = await presets.block_impact(db, kind="block", identifier=block["id"])
                assert impact["dependent_cores"] == [{"id": identifier, "name": saved["name"], "revision": 2}]
                assert "assigned_node_count" not in impact  # nodes.read is not granted by cores.read
                assert impact["runtime_state"] == "not_queued"
                with pytest.raises(PresetConflict, match="used"):
                    await presets.remove_block(db, block["id"], 1)
                await db.rollback()
                detached = await detach(db, identifier, 2, block["id"])
                assert detached["revision"] == 3
                assert (await list_saved_bindings(db, identifier))["bindings"] == []
        finally:
            await engine.dispose()

    asyncio.run(exercise())


def test_pinned_revision_rejects_replaced_block_and_copy_keeps_reference(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def exercise():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'versions.db'}")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with sessions() as db:
                core = await modern_draft(db, "Pinned Core")
                block = await presets.create_block(db, name="Reusable socks", kind="native.listener",
                                                   engine="blazecore", document=listener())
                attached = await attach(db, core["id"], 1, block["id"], 1, pin=True)
                assert attached["pinned_revision"] == 1
                copied = await saved_catalog(db).copy(core["id"], 2, "Copied Core")
                bindings = await list_saved_bindings(db, copied["id"])
                assert bindings["bindings"][0]["pinned_revision"] == 1
                assert read_modern_entries((await saved_repository.saved_row(db, copied["id"]))["encrypted_native_config"]) == []
                changed = listener() | {"name": "linked-proxy-next"}
                updated = await presets.replace_block(db, block["id"], 1, name="Reusable socks",
                    engine="blazecore", kind="native.listener", document=changed)
                assert updated["revision"] == 2
                visible = await list_saved_bindings(db, core["id"])
                assert visible["bindings"][0]["stale"] is True
                with pytest.raises(BindingConflict, match="stale"):
                    await compiled_saved_entries(db, await saved_repository.saved_row(db, core["id"]), document_v1=True)
                with pytest.raises(BindingConflict):
                    await compiled_saved_entries(db, await saved_repository.saved_row(db, copied["id"]), document_v1=True)
                assert (await saved_repository.list_assignments(db, core["id"])) == []
        finally:
            await engine.dispose()

    asyncio.run(exercise())


def test_preset_binding_models_deny_extra_secret_and_invalid_revisions():
    with pytest.raises(ValidationError):
        PresetBindingAttachInput(expected_revision=1, expected_block_revision=1,
                                 block_id=str(uuid4()), secret="cannot store")
    with pytest.raises(ValidationError):
        PresetBindingAttachInput(expected_revision=1, expected_block_revision="1", block_id=str(uuid4()))


def test_floating_nested_block_tracks_latest_and_returns_no_secret_in_impact(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def exercise():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'nested-blocks.db'}")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with sessions() as db:
                saved = await modern_draft(db, "Floating Core")
                account = await presets.create_block(db, engine="blazecore", kind="proxy-secret",
                                                     name="Nested credentials", document={"password": "synthetic-initial"})
                template = listener()
                template["protocol"]["password"] = f"%preset:block:{account['id']}:password%"
                proxy = await presets.create_block(db, engine="blazecore", kind="native.listener",
                                                   name="Nested listener", document=template)
                original = await preview_attach(db, saved["id"], 1, proxy["id"], 1)
                assert original["added_entries"] == [{"name": "linked-proxy", "kind": "listener"}]
                assert "synthetic-initial" not in str(original)
                await attach(db, saved["id"], 1, proxy["id"], 1, pin=False)
                latest = await compiled_saved_entries(db, await saved_repository.saved_row(db, saved["id"]), document_v1=True)
                assert latest[0]["protocol"]["password"] == "synthetic-initial"
                changed = await presets.replace_block(db, account["id"], 1, engine="blazecore",
                                                      kind="proxy-secret", name="Nested credentials",
                                                      document={"password": "synthetic-rotated"})
                assert changed["revision"] == 2
                latest = await compiled_saved_entries(db, await saved_repository.saved_row(db, saved["id"]), document_v1=True)
                assert latest[0]["protocol"]["password"] == "synthetic-rotated"
                body = await list_saved_bindings(db, saved["id"])
                assert "synthetic-rotated" not in str(body)
                assert body["bindings"][0]["stale"] is False
                impact = await presets.block_impact(db, kind="block", identifier=account["id"])
                assert {item["id"] for item in impact["dependent_blocks"]} == {proxy["id"]}
                assert {item["id"] for item in impact["dependent_cores"]} == {saved["id"]}
                assert "synthetic-initial" not in str(impact)
                assert "synthetic-rotated" not in str(impact)
                assert "assigned_node_count" not in impact
                assert impact["runtime_state"] == "not_queued"
                with pytest.raises(PresetConflict):
                    await presets.remove_block(db, account["id"], 2)
        finally:
            await engine.dispose()

    asyncio.run(exercise())


def test_duplicate_native_entries_fail_preview_and_keep_saved_document_unchanged(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def exercise():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'duplicate.db'}")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with sessions() as db:
                saved = await modern_draft(db, "Collision Core")
                existing = listener()
                await native_fields.append_saved_native_entries(db, saved["id"], 1, [existing])
                block = await presets.create_block(db, name="Duplicate Socks", engine="blazecore",
                                                   kind="native.listener", document=existing)
                with pytest.raises(ValueError, match="duplicated"):
                    await preview_attach(db, saved["id"], 2, block["id"], 1)
                with pytest.raises(ValueError, match="duplicated"):
                    await attach(db, saved["id"], 2, block["id"], 1, pin=False)
                await db.rollback()
                assert (await list_saved_bindings(db, saved["id"]))["bindings"] == []
                persisted = await saved_repository.saved_row(db, saved["id"])
                assert persisted["revision"] == 2
                assert read_modern_entries(persisted["encrypted_native_config"]) == [existing]
        finally:
            await engine.dispose()

    asyncio.run(exercise())


def test_native_tls_resource_references_compose_only_in_private_assignment_payload(tmp_path, monkeypatch):
    """Native QUIC config can depend on vault TLS without copying a key to saved Core."""
    from datetime import UTC, datetime, timedelta

    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    from cryptography.x509.oid import NameOID
    from sqlalchemy import insert

    from app.db.tls import tls_presets
    from app.tls_material.adapters.vault import encrypt_private_key

    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    now = datetime.now(UTC)
    cert = (x509.CertificateBuilder()
            .subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "synthetic.example.org")]))
            .issuer_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "synthetic.example.org")]))
            .public_key(key.public_key()).serial_number(x509.random_serial_number())
            .not_valid_before(now - timedelta(days=1)).not_valid_after(now + timedelta(days=30))
            .sign(key, hashes.SHA256()).public_bytes(serialization.Encoding.PEM).decode())
    private = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                serialization.NoEncryption()).decode()

    async def exercise():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'tls-blocks.db'}")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with sessions() as db:
                saved = await modern_draft(db, "Core with nested TLS")
                tls_id = str(uuid4())
                await db.execute(insert(tls_presets).values(
                    id=tls_id, name="Synthetic shared H3", certificate_pem=cert,
                    encrypted_private_key=encrypt_private_key(private),
                    fingerprint_sha256="0" * 64, subject="fixture", not_after=now + timedelta(days=30),
                    revision=1,
                ))
                await db.commit()
                native = [
                    {"pem": "shared-cert", "data": f"%preset:tls:{tls_id}:certificate%"},
                    {"pem": "shared-key", "data": f"%preset:tls:{tls_id}:private_key%"},
                    {"name": "h3-listener", "address": "0.0.0.0:24444", "transport": "quic",
                     "quic_settings": {"cert": "shared-cert", "key": "shared-key", "alpn_protocols": ["h3"]},
                     "protocol": {"type": "hysteria2", "password": "synthetic-H3-password", "udp_enabled": True},
                     "rules": [{"conditions": {"any_destination": True}, "action": "allow",
                                "client_chain": {"protocol": {"type": "direct"}}}]},
                ]
                block = await presets.create_block(db, engine="blazecore", kind="native.entries",
                                                   name="Shared TLS H3", document=native)
                preflight = await preview_attach(db, saved["id"], 1, block["id"], 1)
                assert preflight["added_entries"] == [
                    {"name": "shared-cert", "kind": "pem"},
                    {"name": "shared-key", "kind": "pem"},
                    {"name": "h3-listener", "kind": "listener"},
                ]
                assert private not in str(preflight) and cert not in str(preflight)
                await attach(db, saved["id"], 1, block["id"], 1, pin=False)
                row = await saved_repository.saved_row(db, saved["id"])
                assert read_modern_entries(row["encrypted_native_config"]) == []
                compiled = await compiled_saved_entries(db, row, document_v1=True)
                assert compiled[0]["data"] == cert and compiled[1]["data"] == private
                assert compiled[2] == native[2]
                visible = await list_saved_bindings(db, saved["id"])
                assert private not in str(visible) and cert not in str(visible)
                impact = await presets.block_impact(db, kind="tls", identifier=tls_id)
                assert [item["id"] for item in impact["dependent_blocks"]] == [block["id"]]
                assert [item["id"] for item in impact["dependent_cores"]] == [saved["id"]]
                assert impact["runtime_state"] == "not_queued"
        finally:
            await engine.dispose()

    asyncio.run(exercise())
