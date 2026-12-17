"""Append-only authoring for saved BlazeCore documents never leaks or overwrites secrets."""

import asyncio
from uuid import uuid4

import pytest
from cryptography.fernet import Fernet
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.blazecore_native_gate.adapters.document import validate_native_entries
from app.core_configs_catalog.adapters import editor as application, repository
from app.core_configs_catalog.domain import append_native_operator_entries, public_native_routes
from app.db.base import Base
from app.routers import core_catalog_fields_http as native_fields
from app.routers.saved_core_configs import NativeEntriesAppendInput
from tests.core_editor_fixtures import modern_draft, read_modern_entries


def test_append_exact_native_entry_preserves_existing_credentials_and_groups():
    existing = [{
        "name": "existing-socks", "address": "127.0.0.1:31080", "transport": "tcp",
        "protocol": {"type": "socks", "username": "synthetic-user", "password": "synthetic-secret"},
        "rules": [{"conditions": {"any_destination": True}, "action": "allow",
                   "client_chain": {"protocol": {"type": "direct"}}}],
    }]
    group = {"client_group": "wg-egress", "type": "round-robin", "client_chains": [{"chain": [{
        "address": "vpn.example.org:51820", "protocol": {"type": "wireguard",
            "private_key": "synthetic-wg-key", "public_key": "synthetic-peer", "traffic": "raw_ip"},
    }]}]}
    merged = append_native_operator_entries(existing, [group])
    assert merged == existing + [group]
    assert merged[0] is not existing[0]
    assert public_native_routes(merged)["groups"][0]["protocols"] == ["wireguard"]
    assert existing[0]["protocol"]["password"] == "synthetic-secret"
    with pytest.raises(ValueError, match="duplicated"):
        validate_native_entries(append_native_operator_entries(merged, [group]), {})
    with pytest.raises(ValueError, match="conflicting"):
        validate_native_entries(append_native_operator_entries(existing, [{**existing[0], "name": "other"}]), {})


def test_native_templates_reject_placeholders_and_unexpanded_preset_references():
    for value, error in [
        ("REPLACE_WITH_BASE64_PRIVATE_KEY", "Replace example"),
        ("%preset:block:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa%", "reference expansion"),
        ("%{preset:block:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa}", "reference expansion"),
    ]:
        group = {"client_group": "outgoing", "client_chain": {"address": "vpn.example.org:51820",
                  "protocol": {"type": "wireguard", "private_key": value}}}
        with pytest.raises(ValueError, match=error):
            append_native_operator_entries([], [group])
    with pytest.raises(ValidationError):
        NativeEntriesAppendInput(expected_revision=1, entries=[])
    with pytest.raises(ValidationError):
        NativeEntriesAppendInput(expected_revision='1', entries=[{"client_group": "test"}])


def test_native_egress_group_append_is_encrypted_and_node_inert(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def exercise():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'saved.db'}")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with sessions() as db:
                saved = await modern_draft(db, "Native WG output")
                identifier = saved["id"]
                listener = {"name": "wg-inbound", "address": "0.0.0.0:51820",
                            "protocol": {"type": "wireguard", "traffic": "raw_ip",
                                         "peers": [{"public_key": "synthetic-peer", "allowed_ips": ["10.77.0.2/32"]}]},
                            "rules": [{"masks": "10.77.0.0/24", "action": "allow"}]}
                group = {"client_group": "reality-egress", "type": "selector", "default": "edge-a",
                         "client_chains": [{"chain": [{"name": "edge-a", "address": "edge.example.org:443",
                           "protocol": {"type": "reality", "public_key": "synthetic-public", "sni_hostname": "edge.example.org",
                           "protocol": {"type": "vless", "user_id": str(uuid4())}}}]}]}
                first = await native_fields.append_saved_native_entries(db, identifier, 1, [listener])
                assert first["revision"] == 2
                result = await native_fields.append_saved_native_entries(db, identifier, 2, [group])
                assert result["revision"] == 3
                assert result["native_summary"]["groups"] == ["reality-egress"]
                with pytest.raises(application.SavedConfigurationError, match="changed"):
                    await native_fields.append_saved_native_entries(db, identifier, 2, [group])
                row = await repository.saved_row(db, identifier)
                protected = row["encrypted_native_config"]
                assert "edge.example.org" not in protected and "synthetic-public" not in protected
                entries = read_modern_entries(protected)
                assert entries == [listener, group]
                assert read_modern_entries(protected) == entries
                assert len((await application.list_saved_native_routes(db, identifier, document_v1=True))["groups"]) == 1
                assert len(await repository.list_assignments(db, identifier)) == 0
        finally:
            await engine.dispose()

    asyncio.run(exercise())
