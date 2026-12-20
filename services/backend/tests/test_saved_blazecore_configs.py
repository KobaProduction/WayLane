"""Standalone BlazeCore documents: encrypted source snapshots and explicit Node CAS."""

import asyncio
import hashlib
import json
from datetime import UTC, datetime
from uuid import uuid4

import pytest
from cryptography.fernet import Fernet
from sqlalchemy import insert, select, text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.blazecore_control.domain.release import (
    BLAZE_CAPABILITY,
    BLAZE_MANAGEMENT_CAPABILITY,
    BLAZE_STABLE_IMAGE,
    blaze_pilot_config,
)
from app.blazecore_native_gate.adapters.document import BLAZE_NATIVE_CAPABILITY
from app.blazecore_profile.adapters import public_profile
from app.blazecore_profile.domain import BLAZE_PROFILE_CAPABILITY
from app.blazecore_usage.adapters import BLAZE_ACCESS_CAPABILITY
from app.core_catalog_records.adapters import saved_catalog
from app.core_catalog_records.domain import RecordConflict
from app.core_configs_catalog.adapters import editor as application, inbound_queries, repository
from app.db.base import Base
from app.db.editor_history import versions
from app.db.models import (
    blazecore_saved_configs,
    core_editor_history,
    node_agent_blazecore_desired,
    node_agent_blazecore_profiles,
    node_agent_registrations,
)
from app.routers.saved_core_configs import list_blazecore_configs
from app.tls_material.adapters.vault import decrypt_private_key, encrypt_private_key

CAPABILITIES = [BLAZE_CAPABILITY, BLAZE_MANAGEMENT_CAPABILITY, BLAZE_ACCESS_CAPABILITY,
                BLAZE_PROFILE_CAPABILITY, BLAZE_NATIVE_CAPABILITY]


def synthetic_native():
    return [{
        "name": "fixture", "address": "127.0.0.1:32081", "transport": "tcp",
        "protocol": {"type": "socks", "username": "synthetic-user", "password": "synthetic-password", "udp_enabled": False},
        "rules": [{"conditions": {"any_destination": True}, "action": "allow",
                   "client_chain": {"protocol": {"type": "direct"}}}],
    }]


def test_saved_config_preserves_secrets_and_requires_explicit_assignment(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def exercise():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'saved.db'}")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        now = datetime.now(UTC)
        node = str(uuid4())
        source = encrypt_private_key(json.dumps(synthetic_native()))
        try:
            async with sessions() as db:
                await db.execute(insert(node_agent_registrations).values(
                    node_uuid=node, secret_hash=hashlib.sha256(b"synthetic-only").hexdigest(),
                    invitation_id=None, display_name="test-node", agent_version="0.1.0",
                    status="approved", capabilities=CAPABILITIES, created_at=now,
                ))
                await db.execute(insert(node_agent_blazecore_desired).values(
                    node_uuid=node, generation=3, applied_generation=3, action="deploy",
                    image=BLAZE_STABLE_IMAGE, config=blaze_pilot_config(BLAZE_STABLE_IMAGE),
                    runtime_status="running", updated_at=now,
                ))
                await db.execute(insert(node_agent_blazecore_profiles).values(
                    node_uuid=node, generation=3, revision=8, applied_revision=8,
                    encrypted_native_config=source, encrypted_xhttp_publications=None,
                    native_summary={"listener_count": 1, "names": ["fixture"], "ports": [32081]},
                    host=None, ports={}, status="applied", updated_at=now,
                ))
                await db.commit()
                document = await saved_catalog(db).capture(node, "  Blazecore baseline  ")
                assert document["name"] == "Blazecore baseline"
                assert document["revision"] == 1
                assert "encrypted_native_config" not in document
                listing = await repository.list_saved(db)
                assert len(listing) == 1
                assert "encrypted_native_config" not in listing[0]
                assert "synthetic-password" not in str(listing)
                row = await repository.saved_row(db, document["id"])
                assert row["encrypted_native_config"] == source
                assert "synthetic-password" not in str(row)
                assert row["native_summary"]["listener_count"] == 1
                current = (await db.execute(select(node_agent_blazecore_profiles))).mappings().one()
                assert current["revision"] == 8  # Save never deploys.
                with pytest.raises(application.SavedConfigurationError, match="changed"):
                    await application.apply_saved_configuration(db, node, document["id"],
                        expected_generation=3, expected_profile_revision=8,
                        expected_config_revision=999)
                outcome = await application.apply_saved_configuration(db, node, document["id"],
                    expected_generation=3, expected_profile_revision=8,
                    expected_config_revision=1)
                assert outcome["revision"] == 9 and outcome["status"] == "pending"
                profile = (await db.execute(select(node_agent_blazecore_profiles))).mappings().one()
                assert profile["source_config_id"] == document["id"]
                assert profile["source_config_revision"] == 1
                assert json.loads(decrypt_private_key(profile["encrypted_native_config"])) == synthetic_native()
                assert public_profile(profile)["source_config_id"] == document["id"]
                # Saved document is immutable across assignment; no secrets to clients.
                listing_http = await list_blazecore_configs(db=db, _=object())
                assert "synthetic-password" not in str(listing_http)
                assert len(listing_http["items"]) == 1
                assert (await db.execute(select(blazecore_saved_configs))).mappings().one()["revision"] == 1
        finally:
            await engine.dispose()

    asyncio.run(exercise())


def test_saved_config_name_validation():
    from app.core_configs_catalog.domain import configuration_name

    assert configuration_name("  production sample  ") == "production sample"
    for value in ("", " ", "x" * 129, "bad\nname"):
        with pytest.raises(ValueError):
            configuration_name(value)


def test_standalone_local_proxy_creation_and_write_only_credentials(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def exercise():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'draft.db'}")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with sessions() as db:
                created = await application.create_saved_configuration(db, " Standalone proxy ")
                identifier = created["id"]
                assert created["name"] == "Standalone proxy"
                assert (await db.execute(select(node_agent_blazecore_profiles))).first() is None
                initial = await inbound_queries.list_local_proxy_editor(db, identifier)
                assert initial["items"] == [] and initial["revision"] == 1

                result = await application.add_local_proxy(db, identifier, 1, "internal-proxy", "mixed",
                                                           2080, "login", "never-leak-this-pass")
                assert result["revision"] == 2
                public = await inbound_queries.list_local_proxy_editor(db, identifier)
                assert public["items"] == [{"name": "internal-proxy", "kind": "mixed",
                                             "address": "127.0.0.1:2080", "has_credentials": True}]
                assert "login" not in str(public) and "never-leak-this-pass" not in str(public)
                with pytest.raises(application.SavedConfigurationError, match="changed"):
                    await application.update_local_proxy(db, identifier, 1, "internal-proxy",
                                                         "new", "new-password")
                with pytest.raises(ValueError, match="Duplicated|duplicated"):
                    await application.add_local_proxy(db, identifier, 2, "internal-proxy", "socks",
                                                      2081, "login", "password")
                edited = await application.update_local_proxy(db, identifier, 2, "internal-proxy",
                                                              "new-login", "new-pass", port=2081)
                assert edited["revision"] == 3
                row = await repository.saved_row(db, identifier)
                assert "never-leak-this-pass" not in str(row)
                plaintext = json.loads(decrypt_private_key(row["encrypted_native_config"]))
                assert plaintext[0]["protocol"]["username"] == "new-login"
                assert plaintext[0]["protocol"]["password"] == "new-pass"
                assert plaintext[0]["address"] == "127.0.0.1:2081"
                assert (await db.execute(select(node_agent_blazecore_profiles))).first() is None
        finally:
            await engine.dispose()

    asyncio.run(exercise())


def test_saved_config_copy_assignment_usage_and_safe_delete(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def exercise():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'lifecycle.db'}")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with sessions() as db:
                created = await application.create_saved_configuration(db, "Independent source")
                identifier = created["id"]
                await application.add_local_proxy(db, identifier, 1, "private-socks", "socks",
                                                  32081, "qa-user", "do-not-disclose")
                original = await repository.saved_row(db, identifier)
                with pytest.raises(RecordConflict, match="changed"):
                    await saved_catalog(db).copy(identifier, 1, "Wrong version")
                copied = await saved_catalog(db).copy(identifier, 2, "  Independent copy  ",
                )
                assert copied["name"] == "Independent copy" and copied["revision"] == 1
                assert copied["id"] != identifier
                duplicate = await repository.saved_row(db, copied["id"])
                assert original["encrypted_native_config"] == duplicate["encrypted_native_config"]
                assert original["encrypted_xhttp_publications"] == duplicate["encrypted_xhttp_publications"]
                assert duplicate["native_summary"] == original["native_summary"]
                assert "do-not-disclose" not in str(copied)
                assert (await db.execute(select(node_agent_blazecore_profiles))).first() is None

                node = str(uuid4())
                now = datetime.now(UTC)
                await db.execute(insert(node_agent_registrations).values(
                    node_uuid=node, secret_hash=hashlib.sha256(b"test-identity").hexdigest(),
                    invitation_id=None, display_name="QA node", agent_version="0.1.0",
                    status="approved", capabilities=CAPABILITIES, created_at=now,
                ))
                await db.execute(insert(node_agent_blazecore_profiles).values(
                    node_uuid=node, generation=4, revision=6, applied_revision=6,
                    encrypted_native_config=duplicate["encrypted_native_config"],
                    encrypted_xhttp_publications=None,
                    source_config_id=copied["id"], source_config_revision=1,
                    native_summary=duplicate["native_summary"], host=None,
                    ports={}, status="applied", updated_at=now,
                ))
                await db.commit()
                assigned = await repository.list_assignments(db, copied["id"])
                assert assigned == [{
                    "node_uuid": node, "display_name": "QA node",
                    "source_config_revision": 1, "profile_revision": 6,
                    "applied_revision": 6, "status": "applied",
                }]
                assert "do-not-disclose" not in str(assigned)
                assert await repository.rename_saved(db, copied["id"], 1, "Assigned")
                with pytest.raises(RecordConflict, match="assigned"):
                    await saved_catalog(db).delete(copied["id"], 2)
                assert await repository.saved_row(db, copied["id"]) is not None
                with pytest.raises(RecordConflict, match="changed"):
                    await saved_catalog(db).delete(identifier, 1)
                assert await versions(db, f"blazecore:{identifier}")
                await saved_catalog(db).delete(identifier, 2)
                assert not await versions(db, f"blazecore:{identifier}")
                assert await versions(db, "blazecore:" + copied["id"])
                assert await repository.saved_row(db, identifier) is None
                assert await repository.saved_row(db, copied["id"]) is not None
                remaining = (await db.execute(select(node_agent_blazecore_profiles))).mappings().one()
                assert remaining["source_config_id"] == copied["id"]
        finally:
            await engine.dispose()

    asyncio.run(exercise())


@pytest.mark.asyncio
@pytest.mark.parametrize("foreign_keys", [False, True])
async def test_delete_cascades_only_the_selected_blaze_history(tmp_path, monkeypatch, foreign_keys):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'history.db'}")
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        async with async_sessionmaker(engine, expire_on_commit=False)() as db:
            await db.execute(text("PRAGMA foreign_keys=ON" if foreign_keys else "PRAGMA foreign_keys=OFF"))
            assert bool(await db.scalar(text("PRAGMA foreign_keys"))) is foreign_keys
            saved = await application.create_saved_configuration(db, "Disposable")
            identifier = saved["id"]
            assert await repository.rename_saved(db, identifier, 1, "Renamed")
            node = f"node:{uuid4()}"
            await db.execute(insert(core_editor_history).values(
                document=node, revision=3, blaze_id=identifier, created_at=datetime.now(UTC),
                ciphertext=encrypt_private_key("{}"),
            ))
            await db.commit()
            assert await versions(db, f"blazecore:{identifier}")
            await saved_catalog(db).delete(identifier, 2)
            assert not await versions(db, f"blazecore:{identifier}")
            assert not await versions(db, node)
            assert not (await db.execute(text("PRAGMA foreign_key_check(core_editor_history)"))).all()
    finally:
        await engine.dispose()
