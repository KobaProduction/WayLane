"""TLS resources reuse the native protected-block system without leaking SNI or keys."""

import asyncio
import json
from copy import deepcopy
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from cryptography import x509
from cryptography.fernet import Fernet
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import NameOID
from fastapi import HTTPException
from sqlalchemy import insert, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.composable_presets import adapters as presets
from app.composable_presets.adapters import repository as blocks
from app.composable_presets.domain import CompositionError
from app.core_catalog_bindings.adapters import attach, list_saved_bindings, preview_attach
from app.core_configs_catalog.adapters import inbound_queries, repository as saved_repository
from app.core_configs_catalog.adapters.preset_bindings import BindingConflict, compiled_saved_entries
from app.core_configs_catalog.adapters.preset_overlays import (
    apply_overlay,
    assert_preserved_binding_targets,
    target_identity,
)
from app.core_configs_catalog.domain.preset_targets import public_native_preset_targets
from app.db.base import Base
from app.db.tls import tls_presets
from app.routers import core_catalog_fields_http as native_fields
from app.routers.tls_presets import list_tls_preset_metadata, remove_tls_preset
from app.tls_material.adapters.pems import validate_certificate_pair
from app.tls_material.adapters.vault import encrypt_private_key
from tests.core_editor_fixtures import modern_draft, read_modern_entries


def make_tls_pair(common_name: str):
    private = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    now = datetime.now(UTC)
    cert = (x509.CertificateBuilder()
            .subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, common_name)]))
            .issuer_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, common_name)]))
            .public_key(private.public_key()).serial_number(x509.random_serial_number())
            .not_valid_before(now - timedelta(days=1))
            .not_valid_after(now + timedelta(days=14))
            .sign(private, hashes.SHA256()))
    certificate = cert.public_bytes(serialization.Encoding.PEM).decode()
    private_key = private.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption(),
    ).decode()
    return certificate, private_key


def tls_listener():
    return {
        "name": "private-tls-listener", "address": "127.0.0.1:28443", "transport": "tcp",
        "protocol": {"type": "tls", "tls_targets": {
            "alpha.private.example": {"cert": "old-public-cert", "key": "old-secret-key",
                                      "protocol": {"type": "trojan", "password": "synthetic-password"}},
            "zeta.private.example": {"cert": "old-public-cert-zeta", "key": "old-secret-key-zeta",
                                     "protocol": {"type": "trojan", "password": "synthetic-other-password"}},
        }},
    }


def test_indexed_tls_targets_never_publish_sni_and_reject_retarged_merges():
    entry = tls_listener()
    slots = public_native_preset_targets([entry])
    pair_slots = [slot for slot in slots[0]["slots"] if slot["field"] == "tls.certificate_pair"]
    assert [(slot["pointer"], slot["shape"], slot["target_index"]) for slot in pair_slots] == [
        ("/inbounds/private-tls-listener/protocol/tls_targets/0", "object", 0),
        ("/inbounds/private-tls-listener/protocol/tls_targets/1", "object", 1),
    ]
    for private in ("alpha.private.example", "zeta.private.example", "old-secret-key", "synthetic-password"):
        assert private not in json.dumps(slots)
    identity = target_identity([entry], pair_slots[1]["pointer"])
    assert identity.startswith("tls-target:")
    assert "zeta" not in identity
    merged = apply_overlay([entry], pointer=pair_slots[1]["pointer"], mode="merge",
                           material={"cert": "new-cert", "key": "new-key"})
    assert merged[0]["protocol"]["tls_targets"]["alpha.private.example"] == entry["protocol"]["tls_targets"]["alpha.private.example"]
    assert merged[0]["protocol"]["tls_targets"]["zeta.private.example"]["cert"] == "new-cert"
    assert merged[0]["protocol"]["tls_targets"]["zeta.private.example"]["key"] == "new-key"
    assert merged[0]["protocol"]["tls_targets"]["zeta.private.example"]["protocol"]["password"] == "synthetic-other-password"
    original = deepcopy(entry)
    original["protocol"]["tls_targets"]["beta.private.example"] = {"protocol": {"type": "trojan", "password": "synthetic-third"}}
    assert target_identity([original], pair_slots[1]["pointer"]) != identity
    with pytest.raises(CompositionError):
        assert_preserved_binding_targets([entry], [original], [{
            "insertion_mode": "merge", "target_pointer": pair_slots[1]["pointer"],
        }])
    invalid = deepcopy(entry)
    invalid["protocol"]["tls_targets"]["zeta.private.example"]["certificate_source"] = "external"
    assert not any(slot["pointer"] == pair_slots[1]["pointer"] for slot in
                   public_native_preset_targets([invalid])[0]["slots"])
    unchanged = deepcopy(entry)
    unchanged["protocol"]["tls_targets"]["alpha.private.example"]["protocol"]["password"] = "unrelated"
    assert_preserved_binding_targets([entry], [unchanged], [{
        "insertion_mode": "merge", "target_pointer": pair_slots[1]["pointer"],
    }])
    # A TLS pair binding owns the certificate, not the inner user's password.
    guarded_binding = [{"insertion_mode": "merge", "target_pointer": pair_slots[1]["pointer"],
                        "block_kind": "tls-pair"}]
    changed_password = deepcopy(entry)
    changed_password["protocol"]["tls_targets"]["zeta.private.example"]["protocol"]["password"] = "new-password"
    assert_preserved_binding_targets([entry], [changed_password], guarded_binding)
    changed_cert = deepcopy(entry)
    changed_cert["protocol"]["tls_targets"]["zeta.private.example"]["key"] = "direct-key-rotation"
    with pytest.raises(CompositionError):
        assert_preserved_binding_targets([entry], [changed_cert], guarded_binding)
    changed_protocol = deepcopy(entry)
    changed_protocol["protocol"]["tls_targets"]["zeta.private.example"]["protocol"]["type"] = "vless"
    with pytest.raises(CompositionError):
        assert_preserved_binding_targets([entry], [changed_protocol], guarded_binding)


def test_tls_pair_block_reuse_compiles_live_resource_after_explicit_saved_core_assignment(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def exercise():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'tls-core-link.db'}")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with sessions() as db:
                cert, private = make_tls_pair("private.example")
                tls_id = str(uuid4())
                await db.execute(insert(tls_presets).values(
                    id=tls_id, name="shared-tls", certificate_pem=cert,
                    encrypted_private_key=encrypt_private_key(private),
                    **validate_certificate_pair(cert, private),
                ))
                await db.commit()
                visible_tls = await list_tls_preset_metadata(db=db, _=None)
                candidate = next(item for item in visible_tls if item["id"] == tls_id)
                assert set(candidate) == {"id", "name", "revision", "subject", "not_after"}
                assert cert not in json.dumps(visible_tls, default=str)
                assert private not in json.dumps(visible_tls, default=str)
                first = await presets.ensure_tls_pair_block(db, tls_id)
                second = await presets.ensure_tls_pair_block(db, tls_id)
                assert first["id"] == second["id"]
                assert "shared-tls" in first["name"]
                assert first["kind"] == "tls-pair" and first["engine"] == "blazecore"
                assert first["dependencies"] == [{"kind": "tls", "id": tls_id}]
                stored_block = await blocks.read_block(db, first["id"])
                assert private not in stored_block["encrypted_document"]
                assert "tls:" not in stored_block["encrypted_document"]
                # Refusing to delete an in-use TLS registry asset protects
                # transitive blocks even before any Core is bound.
                with pytest.raises(HTTPException) as deletion:
                    await remove_tls_preset(tls_id, db=db, _=None)
                assert deletion.value.status_code == 409
                await db.rollback()
                created = await modern_draft(db, "TLS node Core")
                core_id = created["id"]
                await native_fields.append_saved_native_entries(db, core_id, 1, [tls_listener()])
                inbounds = await inbound_queries.list_saved_tls_listener_targets(db, core_id)
                assert inbounds == {"revision": 2, "items": [{
                    "name": "private-tls-listener", "target_count": 2, "bindable_count": 2,
                }]}
                unified = await inbound_queries.list_saved_native_inbound_editor(db, core_id)
                assert unified["revision"] == 2
                assert unified["tls"] == inbounds["items"]
                assert unified["proxies"] == unified["wireguard"] == unified["reality"] == unified["xhttp"] == []
                for secret in ("alpha.private.example", "zeta.private.example", "old-secret-key", "synthetic-password"):
                    assert secret not in json.dumps(unified)
                assert "alpha.private.example" not in json.dumps(inbounds)
                assert "zeta.private.example" not in json.dumps(inbounds)
                listing = await list_saved_bindings(db, core_id)
                pointer = next(slot["pointer"] for slot in listing["targets"][0]["slots"]
                               if slot["field"] == "tls.certificate_pair" and slot["target_index"] == 1)
                assert pointer == "/inbounds/private-tls-listener/protocol/tls_targets/1"
                preview = await preview_attach(db, core_id, 2, first["id"], 1,
                                               insertion_mode="merge", target_pointer=pointer)
                assert "private.example" not in json.dumps(preview)
                assert private not in json.dumps(preview)
                bound = await attach(db, core_id, 2, first["id"], 1, pin=True,
                                     insertion_mode="merge", target_pointer=pointer)
                assert bound["core_revision"] == 3
                row = await saved_repository.saved_row(db, core_id)
                source = read_modern_entries(row["encrypted_native_config"])
                assert source[0]["protocol"]["tls_targets"]["zeta.private.example"]["key"] == "old-secret-key-zeta"
                assert private not in row["encrypted_native_config"]
                compiled = await compiled_saved_entries(db, row, document_v1=True)
                target = compiled[0]["protocol"]["tls_targets"]["zeta.private.example"]
                assert target["cert"] == cert and target["key"] == private
                assert compiled[0]["protocol"]["tls_targets"]["alpha.private.example"]["cert"] == "old-public-cert"
                assert target["protocol"]["password"] == "synthetic-other-password"
                impact = await presets.block_impact(db, kind="tls", identifier=tls_id)
                assert any(item["id"] == core_id for item in impact["dependent_cores"])
                # A floating TLS sub-reference follows a cert rotation, even
                # if the reusable block revision is explicitly pinned.
                rotated_cert, rotated_key = make_tls_pair("private.example")
                await db.execute(update(tls_presets).where(tls_presets.c.id == tls_id).values(
                    certificate_pem=rotated_cert, encrypted_private_key=encrypt_private_key(rotated_key),
                    revision=2, **validate_certificate_pair(rotated_cert, rotated_key),
                ))
                await db.commit()
                source_after = await saved_repository.saved_row(db, core_id)
                assert source_after["revision"] == 3
                second_compiled = await compiled_saved_entries(db, source_after, document_v1=True)
                rotated = second_compiled[0]["protocol"]["tls_targets"]["zeta.private.example"]
                assert rotated["cert"] == rotated_cert and rotated["key"] == rotated_key
                assert (await saved_repository.list_assignments(db, core_id)) == []
                with pytest.raises(BindingConflict):
                    await preview_attach(db, core_id, 3, first["id"], 1,
                                         insertion_mode="replace", target_pointer=pointer)
        finally:
            await engine.dispose()

    asyncio.run(exercise())


def test_tls_listener_summary_reports_safe_bindable_count_for_provider_backed_targets():
    from app.core_configs_catalog.domain.preset_targets import public_native_preset_targets

    source = tls_listener()
    source["protocol"]["tls_targets"]["zeta.private.example"]["certificate_source"] = "external-provider"
    summary = public_native_preset_targets([source])
    assert sum(slot["field"] == "tls.certificate_pair" for slot in summary[0]["slots"]) == 1
    assert "zeta.private.example" not in json.dumps(summary)
