"""Encrypted block registry, nested composition, TLS rotation impact and RBAC-safe projections."""

import asyncio
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from cryptography import x509
from cryptography.fernet import Fernet
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import NameOID
from fastapi import HTTPException
from sqlalchemy import insert, select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.composable_presets import adapters as application
from app.composable_presets.adapters import repository
from app.composable_presets.domain import CompositionError, PresetConflict
from app.db.base import Base
from app.db.composable_presets import composable_preset_blocks
from app.db.tls import tls_presets
from app.routers.composable_presets import (
    get_reusable_block,
    list_reusable_blocks,
    reusable_block_impact,
    tls_block_impact,
)
from app.routers.tls_presets import CertificateRotation, _rotate
from app.tls_material.adapters.vault import encrypt_private_key


def make_tls_pair():
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    now = datetime.now(UTC)
    cert = (x509.CertificateBuilder()
            .subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "synthetic.example.org")]))
            .issuer_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "synthetic.example.org")]))
            .public_key(key.public_key())
            .serial_number(x509.random_serial_number())
            .not_valid_before(now - timedelta(days=1))
            .not_valid_after(now + timedelta(days=30))
            .sign(key, hashes.SHA256()))
    return (cert.public_bytes(serialization.Encoding.PEM).decode(),
            key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                              serialization.NoEncryption()).decode())


def test_catalog_preserves_nested_secrets_while_reporting_transitive_tls_rotation(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def exercise():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'blocks.db'}")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        cert, key = make_tls_pair()
        tls_id = str(uuid4())
        try:
            async with sessions() as db:
                await db.execute(insert(tls_presets).values(
                    id=tls_id, name="shared-auth-tls", certificate_pem=cert,
                    encrypted_private_key=encrypt_private_key(key),
                    fingerprint_sha256="0" * 64, subject="fixture", not_after=datetime.now(UTC)+timedelta(days=30),
                    revision=1,
                ))
                await db.commit()

                user = await application.create_block(db, name="Proxy account", kind="proxy-user",
                    engine="any", document={"user": "local-qa", "pass": "synthetic-private-password"})
                accounts = await application.create_block(db, name="Proxy accounts list", kind="accounts",
                    engine="xray", document=[f"%preset:block:{user['id']}%"])
                tls_wrapper = await application.create_block(db, name="TLS bundle", kind="certificate",
                    engine="xray", document={"cert": f"%preset:tls:{tls_id}:certificate%",
                                             "key": f"%preset:tls:{tls_id}:private_key%"})
                layered = await application.create_block(db, name="Full proxy block", kind="proxy",
                    engine="xray", document={"$merge": [
                        {"accounts": f"%preset:block:{accounts['id']}%"},
                        {"tls": f"%preset:block:{tls_wrapper['id']}%"},
                        {"network": "tcp"},
                    ]})
                assert layered["schema_version"] == 1 and layered["revision"] == 1
                assert layered["dependencies"] == sorted([
                    {"kind": "block", "id": accounts["id"]},
                    {"kind": "block", "id": tls_wrapper["id"]},
                ], key=lambda d: (d["kind"], d["id"]))
                rows = await list_reusable_blocks(db)
                assert len(rows) == 4
                assert all("encrypted_document" not in row and "document" not in row for row in rows)
                assert all("synthetic-private-password" not in str(row) for row in rows)
                assert "synthetic-private-password" not in str(await get_reusable_block(UUID(user["id"]), db))
                saved_cipher = await db.scalar(select(composable_preset_blocks.c.encrypted_document).where(
                    composable_preset_blocks.c.id == user["id"]))
                assert "synthetic-private-password" not in saved_cipher

                result = await application.resolve_for_node(db, f"%preset:block:{layered['id']}%", "xray")
                assert result["accounts"] == [{"user": "local-qa", "pass": "synthetic-private-password"}]
                assert result["tls"]["key"] == key
                assert result["tls"]["cert"] == cert
                assert result["network"] == "tcp"
                assert "synthetic-private-password" not in str(await repository.list_blocks(db, 501))
                public = await application.list_public_blocks(db)
                assert public and all("encrypted_document" not in row for row in public)
                assert all("document" not in row for row in public)

                impact = await tls_block_impact(UUID(tls_id), db)
                assert impact["runtime_state"] == "not_queued"
                assert {row["id"] for row in impact["dependent_blocks"]} == {tls_wrapper["id"], layered["id"]}
                before = await reusable_block_impact(UUID(user["id"]), db)
                assert {row["id"] for row in before["dependent_blocks"]} == {accounts["id"], layered["id"]}

                _, next_key = make_tls_pair()
                new_cert, new_key = make_tls_pair()
                # Use a valid matching certificate/key pair; the redundant key never enters storage.
                assert next_key != new_key
                rotated = await _rotate(db, tls_id, CertificateRotation(certificate=new_cert, private_key=new_key))
                assert rotated["revision"] == 2 and rotated["agent_count"] == 0
                assert rotated["dependent_block_count"] == 2
                assert rotated["dependent_blocks_runtime_state"] == "not_queued"
                after = await application.resolve_for_node(db, f"%preset:block:{layered['id']}%", "xray")
                assert after["tls"]["key"] == new_key and after["tls"]["key"] != key
                assert after["accounts"] == result["accounts"]
                with pytest.raises(CompositionError, match="revision"):
                    await application.validate_block(db, "xray", f"%preset:tls:{tls_id}@1%")

                renamed = await application.replace_block(db, user["id"], 1, name="Proxy account",
                    kind="proxy-user", engine="any", document={"user": "local-qa", "pass": "rotated-private-password"})
                assert renamed["revision"] == 2
                with pytest.raises(PresetConflict):
                    await application.replace_block(db, user["id"], 1, name="Proxy account",
                        kind="proxy-user", engine="any", document={"pass": "stale"})
                assert (await application.resolve_for_node(db, f"%preset:block:{layered['id']}%", "xray"))["accounts"] == [
                    {"user": "local-qa", "pass": "rotated-private-password"}]
                with pytest.raises(PresetConflict, match="used"):
                    await application.remove_block(db, user["id"], 2)
                with pytest.raises(CompositionError, match="support"):
                    await application.create_block(db, name="Cross-engine misuse", kind="invalid",
                        engine="blazecore", document=f"%preset:block:{layered['id']}%")
                with pytest.raises(CompositionError, match="itself"):
                    await application.replace_block(db, layered['id'], 1, name="Full proxy block",
                        kind="proxy", engine="xray", document=f"%preset:block:{layered['id']}%")
                with pytest.raises(HTTPException) as exc:
                    await get_reusable_block(uuid4(), db)
                assert exc.value.status_code == 404
        finally:
            await engine.dispose()

    asyncio.run(exercise())
