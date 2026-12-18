"""Private native JSON Pointer overlays are revisioned, secret-free, and never a Node write."""

import asyncio
import json
from uuid import uuid4

import pytest
from cryptography.fernet import Fernet
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.composable_presets import adapters as presets
from app.composable_presets.domain import CompositionError
from app.core_catalog_bindings.adapters import attach, detach, list_saved_bindings, preview_attach
from app.core_catalog_records.adapters import saved_catalog
from app.core_configs_catalog.adapters import editor as cores, repository as saved_repository
from app.core_configs_catalog.adapters.preset_bindings import BindingConflict, compiled_saved_entries
from app.core_configs_catalog.adapters.preset_overlays import apply_overlay, check_overlay, pointer_tokens
from app.db.base import Base
from app.routers import core_catalog_fields_http as native_fields
from app.routers.saved_core_preset_workspace_http import PresetBindingAttachInput
from tests.core_editor_fixtures import modern_draft, read_modern_entries


def listener():
    return {
        "name": "local-socks", "address": "127.0.0.1:31678", "transport": "tcp",
        "protocol": {"type": "socks", "username": "local", "password": "synthetic-original"},
        "rules": [{"conditions": {"any_destination": True}, "action": "allow",
                   "client_chain": {"protocol": {"type": "direct"}}}],
    }


def test_overlay_pointer_is_bounded_and_cannot_access_reserved_or_missing_paths():
    original = [listener()]
    replacement = apply_overlay(original, pointer="/0/protocol/password", mode="replace", material="updated")
    assert replacement[0]["protocol"]["password"] == "updated"
    assert original[0]["protocol"]["password"] == "synthetic-original"
    merged = apply_overlay(original, pointer="/0/protocol", mode="merge", material={"password": "updated"})
    assert merged[0]["protocol"]["username"] == "local"
    assert merged[0]["protocol"]["password"] == "updated"
    concat = apply_overlay(original, pointer="/0/rules", mode="concat", material=[listener()["rules"][0]])
    assert len(concat[0]["rules"]) == 2
    for pointer in ["", "0/protocol", "/99/protocol", "/00", "/0/missing/item", "/0/__proto__",
                    "/0/protocol/constructor", "/0/protocol/prototype", "/0/~2", "/0//password",
                    "/0/rules/-", "/0/rules/9", "/0/protocol/type/password", "/0/" + "/a" * 13]:
        with pytest.raises(CompositionError):
            apply_overlay(original, pointer=pointer, mode="replace", material="updated")
    for mode, pointer in [("append", "/0"), ("replace", None), ("unsafe", "/0")]:
        with pytest.raises(CompositionError):
            check_overlay(mode, pointer)
    with pytest.raises(CompositionError, match="requires two arrays"):
        apply_overlay(original, pointer="/0/protocol", mode="concat", material=["not-object"])
    with pytest.raises(CompositionError, match="requires two objects"):
        apply_overlay(original, pointer="/0/rules", mode="merge", material={"a": 1})
    with pytest.raises(CompositionError, match="target is unavailable"):
        apply_overlay(original, pointer="/0/protocol/new_secret", mode="replace", material="unexpected")
    assert pointer_tokens("/0/tls~1cert") == ["0", "tls/cert"]


def test_overlay_references_only_compile_privately_with_copy_and_rotation(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def exercise():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'overlays.db'}")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with sessions() as db:
                saved = await modern_draft(db, "Overlay Core")
                await native_fields.append_saved_native_entries(db, saved["id"], 1, [listener()])
                block = await presets.create_block(db, engine="blazecore", kind="secret-field",
                                                   name="Shared Socks Password", document="synthetic-v1-secret")
                listing = await list_saved_bindings(db, saved["id"])
                candidate = next(c for c in listing["candidates"] if c["id"] == block["id"])
                assert not candidate["compatible"] and candidate["reason"] == "unsupported_kind"
                assert candidate["overlay_compatible"] and candidate["overlay_reason"] is None
                assert candidate["value_shape"] == "string"
                pointer = "/0/protocol/password"
                with pytest.raises(ValueError, match="incompatible"):
                    await preview_attach(db, saved["id"], 2, block["id"], 1)
                preview = await preview_attach(db, saved["id"], 2, block["id"], 1,
                                               insertion_mode="replace", target_pointer=pointer)
                assert preview["added_entries"] == []
                canonical_pointer = f"/inbounds/{listener()['name']}/protocol/password"
                assert preview["target_pointer"] == canonical_pointer and preview["insertion_mode"] == "replace"
                assert "synthetic-v1-secret" not in str(preview)
                attached = await attach(db, saved["id"], 2, block["id"], 1, pin=False,
                                        insertion_mode="replace", target_pointer=pointer)
                assert attached["core_revision"] == 3 and attached["pinned_revision"] is None
                row = await saved_repository.saved_row(db, saved["id"])
                assert read_modern_entries(row["encrypted_native_config"]) == [listener()]
                assert "synthetic-v1-secret" not in str(row)
                public = await list_saved_bindings(db, saved["id"])
                assert public["bindings"][0]["target_pointer"] == canonical_pointer
                assert "synthetic-v1-secret" not in json.dumps(public)
                compiled = await compiled_saved_entries(db, row, document_v1=True)
                assert compiled[0]["protocol"]["password"] == "synthetic-v1-secret"
                assert compiled[0]["protocol"]["username"] == "local"
                captured = {}

                async def fake_apply(_db, node_uuid, body, **kwargs):
                    captured.update(node_uuid=node_uuid, entries=body.entries,
                                    config_id=kwargs["source_config_id"])
                    return {"revision": 9, "status": "pending"}

                from app.blazecore_native_gate import adapters

                monkeypatch.setattr(adapters, "set_native_editor", fake_apply)
                from app.core_configs_catalog.adapters import apply_plan

                async def checked_receipt(*args):
                    return {"status": "ready", "mode": "swap"}

                monkeypatch.setattr(apply_plan, "lookup", checked_receipt)
                node_id = str(uuid4())
                result = await cores.apply_saved_configuration(db, node_id, saved["id"],
                    expected_generation=1, expected_profile_revision=0, expected_config_revision=3, operation_id=str(uuid4()))
                assert result == {"revision": 9, "status": "pending"}
                assert captured == {"node_uuid": node_id, "entries": compiled, "config_id": saved["id"]}
                await presets.replace_block(db, block["id"], 1, engine="blazecore",
                                            kind="secret-field", name="Shared Socks Password",
                                            document="synthetic-v2-secret")
                assert (await compiled_saved_entries(db, row, document_v1=True))[0]["protocol"]["password"] == "synthetic-v2-secret"
                assert (await presets.block_impact(db, kind="block", identifier=block["id"]))["dependent_cores"][0]["id"] == saved["id"]
                copied = await saved_catalog(db).copy(saved["id"], 3, "Overlay Copy")
                copy_row = await saved_repository.saved_row(db, copied["id"])
                assert (await compiled_saved_entries(db, copy_row, document_v1=True))[0]["protocol"]["password"] == "synthetic-v2-secret"
                assert (await list_saved_bindings(db, copied["id"]))["bindings"][0]["target_pointer"] == canonical_pointer
                with pytest.raises(BindingConflict, match="already attached"):
                    await attach(db, saved["id"], 3, block["id"], 2, pin=False,
                                 insertion_mode="replace", target_pointer=pointer)
                second = await presets.create_block(db, engine="blazecore", kind="password",
                                                    name="Other password", document="synthetic-duplicate")
                with pytest.raises(BindingConflict, match="Target already"):
                    await preview_attach(db, saved["id"], 3, second["id"], 1,
                                         insertion_mode="replace", target_pointer=pointer)
                assert (await detach(db, saved["id"], 3, block["id"]))["revision"] == 4
                assert (await list_saved_bindings(db, saved["id"]))["bindings"] == []
                assert await saved_repository.list_assignments(db, saved["id"]) == []
        finally:
            await engine.dispose()

    asyncio.run(exercise())


def test_overlay_fail_closed_for_invalid_native_shape_and_stale_pin(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def exercise():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'bad-overlay.db'}")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with sessions() as db:
                saved = await modern_draft(db, "Invalid Overlay")
                await native_fields.append_saved_native_entries(db, saved["id"], 1, [listener()])
                bad = await presets.create_block(db, engine="blazecore", kind="bad-secret",
                                                 name="Invalid native protocol", document={"bogus": "secret"})
                with pytest.raises(ValueError):
                    await preview_attach(db, saved["id"], 2, bad["id"], 1,
                                         insertion_mode="replace", target_pointer="/0/protocol")
                await db.rollback()
                valid = await presets.create_block(db, engine="blazecore", kind="secret-field",
                                                   name="Pinned pass", document="synthetic-pinned")
                await attach(db, saved["id"], 2, valid["id"], 1, pin=True,
                             insertion_mode="replace", target_pointer="/0/protocol/password")
                await presets.replace_block(db, valid["id"], 1, engine="blazecore",
                                            kind="secret-field", name="Pinned pass", document="synthetic-new")
                with pytest.raises(BindingConflict, match="stale"):
                    await compiled_saved_entries(db, await saved_repository.saved_row(db, saved["id"]), document_v1=True)
                with pytest.raises(BindingConflict):
                    await preview_attach(db, saved["id"], 2, bad["id"], 1,
                                         insertion_mode="replace", target_pointer="/0/protocol")
        finally:
            await engine.dispose()

    asyncio.run(exercise())


def test_overlay_fails_closed_when_native_entry_identity_changes(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def exercise():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'reordered.db'}")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with sessions() as db:
                saved = await modern_draft(db, "Reorder protected target")
                first = listener()
                other = listener() | {"name": "second-socks", "address": "127.0.0.1:31679"}
                await native_fields.append_saved_native_entries(db, saved["id"], 1, [first, other])
                block = await presets.create_block(db, engine="blazecore", kind="secret-field",
                                                   name="Reorder secret", document="synthetic-new-password")
                await attach(db, saved["id"], 2, block["id"], 1, pin=False,
                             insertion_mode="replace", target_pointer="/0/protocol/password")
                assert (await compiled_saved_entries(db, await saved_repository.saved_row(db, saved["id"]), document_v1=True))[0]["protocol"]["password"] == "synthetic-new-password"
                original_row = await saved_repository.saved_row(db, saved["id"])
                with pytest.raises(cores.SavedConfigurationError, match="Protected preset target"):
                    await saved_repository.write_native_document(db, original_row, [other], document_v1=True)
                await db.rollback()
                persisted = await saved_repository.saved_row(db, saved["id"])
                assert persisted["revision"] == original_row["revision"]
                assert (await compiled_saved_entries(db, persisted, document_v1=True))[0]["protocol"]["password"] == "synthetic-new-password"
                assert (await list_saved_bindings(db, saved["id"]))["bindings"][0]["target_pointer"] == f"/inbounds/{first['name']}/protocol/password"
                assert await saved_repository.list_assignments(db, saved["id"]) == []
        finally:
            await engine.dispose()

    asyncio.run(exercise())


def test_overlay_http_contract_denies_invalid_mode_or_secret_fields():
    identifier = uuid4()
    model = PresetBindingAttachInput(expected_revision=1, expected_block_revision=1,
                                     block_id=identifier, insertion_mode="replace", target_pointer="/0/protocol/password")
    assert model.insertion_mode == "replace" and model.target_pointer == "/0/protocol/password"
    for invalid in [{"insertion_mode": "unknown"}, {"secret": "synthetic"},
                    {"target_pointer": "/" + "x" * 260}]:
        with pytest.raises(ValidationError):
            PresetBindingAttachInput(expected_revision=1, expected_block_revision=1, block_id=identifier, **invalid)


def test_merge_and_concat_overlay_modes_validate_compiled_native_document(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def exercise():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'merge-concat.db'}")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with sessions() as db:
                saved = await modern_draft(db, "Native merge and concat")
                await native_fields.append_saved_native_entries(db, saved["id"], 1, [listener()])
                wrong_engine = await presets.create_block(db, engine="xray", kind="native-secret",
                                                          name="Xray secret", document={"password": "synthetic"})
                with pytest.raises(ValueError, match="incompatible"):
                    await preview_attach(db, saved["id"], 2, wrong_engine["id"], 1,
                                         insertion_mode="merge", target_pointer="/0/protocol")
                await db.rollback()
                secret = await presets.create_block(db, engine="any", kind="native-secret",
                                                    name="Reusable password", document={"password": "synthetic-merged"})
                await attach(db, saved["id"], 2, secret["id"], 1, pin=False,
                             insertion_mode="merge", target_pointer="/0/protocol")
                rule = {"conditions": {"any_destination": True}, "action": "block"}
                rules = await presets.create_block(db, engine="blazecore", kind="policy-rules",
                                                   name="Additional policy", document=[rule])
                preview = await preview_attach(db, saved["id"], 3, rules["id"], 1,
                                               insertion_mode="concat", target_pointer="/0/rules")
                assert preview["added_entries"] == []
                await attach(db, saved["id"], 3, rules["id"], 1, pin=True,
                             insertion_mode="concat", target_pointer="/0/rules")
                material = await compiled_saved_entries(db, await saved_repository.saved_row(db, saved["id"]), document_v1=True)
                assert material[0]["protocol"] == {"type": "socks", "username": "local", "password": "synthetic-merged"}
                assert material[0]["rules"] == listener()["rules"] + [rule]
                published = await list_saved_bindings(db, saved["id"])
                assert "synthetic-merged" not in str(published)
                assert {item["insertion_mode"] for item in published["bindings"]} == {"merge", "concat"}
                assert (await saved_repository.list_assignments(db, saved["id"])) == []
        finally:
            await engine.dispose()

    asyncio.run(exercise())


def test_nested_tls_key_rotates_through_overlay_without_exposing_material(tmp_path, monkeypatch):
    """TLS material stays in vault; saved Core contains only a block ID and pointer."""
    from datetime import UTC, datetime, timedelta

    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    from cryptography.x509.oid import NameOID
    from sqlalchemy import insert, update

    from app.db.tls import tls_presets
    from app.tls_material.adapters.vault import encrypt_private_key

    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    def tls_pair():
        key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        now = datetime.now(UTC)
        cert = (x509.CertificateBuilder()
                .subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "synthetic.example.org")]))
                .issuer_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "synthetic.example.org")]))
                .public_key(key.public_key()).serial_number(x509.random_serial_number())
                .not_valid_before(now - timedelta(days=1)).not_valid_after(now + timedelta(days=30))
                .sign(key, hashes.SHA256()).public_bytes(serialization.Encoding.PEM).decode())
        pem = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                serialization.NoEncryption()).decode()
        return cert, pem

    async def exercise():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'tls-overlay.db'}")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with sessions() as db:
                saved = await modern_draft(db, "TLS overlay reference")
                pem_entry = {"pem": "shared-private-key", "data": "synthetic-old-pem"}
                await native_fields.append_saved_native_entries(db, saved["id"], 1, [pem_entry])
                cert, private = tls_pair()
                tls_id = str(uuid4())
                now = datetime.now(UTC)
                await db.execute(insert(tls_presets).values(
                    id=tls_id, name="Synthetic shared TLS", certificate_pem=cert,
                    encrypted_private_key=encrypt_private_key(private), fingerprint_sha256="0" * 64,
                    subject="synthetic", not_after=now + timedelta(days=30), revision=1,
                ))
                await db.commit()
                wrapper = await presets.create_block(db, engine="blazecore", kind="tls-private-field",
                    name="Nested TLS private field", document=f"%preset:tls:{tls_id}:private_key%")
                await attach(db, saved["id"], 2, wrapper["id"], 1, pin=False,
                             insertion_mode="replace", target_pointer="/0/data")
                row = await saved_repository.saved_row(db, saved["id"])
                assert read_modern_entries(row["encrypted_native_config"]) == [pem_entry]
                material = await compiled_saved_entries(db, row, document_v1=True)
                assert material[0]["data"] == private
                visible = await list_saved_bindings(db, saved["id"])
                assert private not in str(visible) and cert not in str(visible)
                impact = await presets.block_impact(db, kind="tls", identifier=tls_id)
                assert [item["id"] for item in impact["dependent_blocks"]] == [wrapper["id"]]
                assert [item["id"] for item in impact["dependent_cores"]] == [saved["id"]]
                new_cert, new_private = tls_pair()
                await db.execute(update(tls_presets).where(tls_presets.c.id == tls_id).values(
                    certificate_pem=new_cert, encrypted_private_key=encrypt_private_key(new_private),
                    revision=2,
                ))
                await db.commit()
                refreshed = await compiled_saved_entries(db, await saved_repository.saved_row(db, saved["id"]), document_v1=True)
                assert refreshed[0]["data"] == new_private and refreshed[0]["data"] != private
                assert (await saved_repository.list_assignments(db, saved["id"])) == []
        finally:
            await engine.dispose()

    asyncio.run(exercise())


def test_preset_bindings_read_does_not_expose_decryption_errors(monkeypatch):
    from fastapi import HTTPException

    from app.core_catalog_bindings import adapters as preset_bindings
    from app.routers.saved_core_preset_workspace_http import list_blazecore_preset_bindings

    async def unavailable(_db, _id):
        raise ValueError("synthetic secret from unusable saved ciphertext")

    monkeypatch.setattr(preset_bindings, "list_saved_bindings", unavailable)

    async def exercise():
        with pytest.raises(HTTPException) as error:
            await list_blazecore_preset_bindings(uuid4(), None)
        assert error.value.status_code == 409
        assert "synthetic secret" not in str(error.value.detail)

    asyncio.run(exercise())
