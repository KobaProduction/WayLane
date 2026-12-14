"""One editor Save commits native visual changes with guarded JSON atomically."""

import asyncio
import json
from copy import deepcopy
from uuid import UUID

import pytest
from cryptography.fernet import Fernet
from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core_configs_catalog import application, repository
from app.db.base import Base
from app.node_blazecore_native import decode_native_entries
from app.routers.saved_core_configs import EditorDocumentInput, save_blazecore_editor_document
from tests.test_saved_blazecore_protected_json import group, listener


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


def test_editor_document_atomic_mixed_save_and_conflicts(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def exercise():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'editor.db'}")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with sessions() as db:
                saved = await application.create_saved_configuration(db, "Native editor")
                identifier = saved["id"]
                await application.append_saved_native_entries(db, identifier, 1, [listener(), group()])
                revision = 2
                projection = await application.list_saved_protected_json(db, identifier)
                edited = deepcopy(projection["entries"])
                edited[0]["protocol"]["password"] = "rotated-synthetic-password"
                outcome = await application.update_saved_editor_document(
                    db, identifier, revision, name="Unified editor document",
                    protected_entries=edited,
                    group_policies=[{"name": "vpn-egress", "strategy": "selector", "default": "wg-path"}],
                    routing_links=[{"name": "office-socks", "mode": "group", "group_name": "vpn-egress"}],
                )
                assert outcome["revision"] == 3
                assert outcome["name"] == "Unified editor document"
                row = await repository.saved_row(db, identifier)
                assert row["revision"] == 3 and row["name"] == "Unified editor document"
                assert "rotated-synthetic-password" not in row["encrypted_native_config"]
                actual = decode_native_entries(row["encrypted_native_config"])
                assert actual[0]["protocol"]["password"] == "rotated-synthetic-password"
                assert actual[0]["protocol"]["new_future_schema"] == listener()["protocol"]["new_future_schema"]
                assert actual[0]["rules"][0]["client_chain"] == "vpn-egress"
                assert actual[1]["type"] == "selector" and actual[1]["default"] == "wg-path"
                assert actual[1]["client_chains"] == group()["client_chains"]
                assert await repository.list_assignments(db, identifier) == []
                with pytest.raises(application.SavedConfigurationError, match="changed"):
                    await application.update_saved_editor_document(
                        db, identifier, revision, name="stale name", routing_links=[{
                            "name": "office-socks", "mode": "direct", "group_name": None,
                        }],
                    )
                unchanged = await application.update_saved_editor_document(db, identifier, 3)
                assert unchanged["unchanged"] and unchanged["revision"] == 3
                # Invalid second operation must not commit the first or rename.
                with pytest.raises(ValueError):
                    await application.update_saved_editor_document(
                        db, identifier, 3, name="should-not-commit",
                        group_policies=[{"name": "vpn-egress", "strategy": "round-robin", "default": None}],
                        routing_links=[{"name": "office-socks", "mode": "group", "group_name": "missing"}],
                    )
                after = await repository.saved_row(db, identifier)
                assert after["revision"] == 3 and after["name"] == "Unified editor document"
                assert json.dumps(decode_native_entries(after["encrypted_native_config"])) == json.dumps(actual)
                # Name-only edits retain native schema and advance once, not as multiple API saves.
                renamed = await application.update_saved_editor_document(db, identifier, 3, name="Renamed")
                assert renamed["revision"] == 4 and renamed["name"] == "Renamed"
        finally:
            await engine.dispose()

    asyncio.run(exercise())


def test_editor_document_http_adapter_reports_conflict_and_invalid_native_changes(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def exercise():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'http-editor.db'}")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with sessions() as db:
                saved = await application.create_saved_configuration(db, "Router fixture")
                identifier = saved["id"]
                await application.append_saved_native_entries(db, identifier, 1, [listener(), group()])
                changed = await save_blazecore_editor_document(
                    UUID(identifier), EditorDocumentInput(expected_revision=2, name="Router saved"), db, None,
                )
                assert changed["revision"] == 3 and changed["name"] == "Router saved"
                with pytest.raises(HTTPException) as stale:
                    await save_blazecore_editor_document(
                        UUID(identifier), EditorDocumentInput(expected_revision=2, name="Stale"), db, None,
                    )
                assert stale.value.status_code == 409
                with pytest.raises(HTTPException) as invalid:
                    await save_blazecore_editor_document(
                        UUID(identifier), EditorDocumentInput(
                            expected_revision=3, protected_entries=[{"name": "unrelated"}],
                        ), db, None,
                    )
                assert invalid.value.status_code == 422
                after = await repository.saved_row(db, identifier)
                assert after["revision"] == 3 and after["name"] == "Router saved"
        finally:
            await engine.dispose()

    asyncio.run(exercise())
