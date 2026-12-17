"""Native DNS and URL-test policies share the protected saved-Core Draft."""

import asyncio
from uuid import UUID

import pytest
from cryptography.fernet import Fernet
from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core_configs_catalog.adapters import repository
from app.core_configs_catalog.domain import change_native_group_policy, local_proxy_entry, public_native_routes
from app.core_configs_catalog.domain.dns import public_listener_dns, update_listener_dns
from app.db.base import Base
from app.routers import core_catalog_fields_http as native_fields
from app.routers.saved_core_configs import (
    EditorDocumentInput,
    get_blazecore_listener_dns,
    preview_blazecore_editor_document,
    save_blazecore_editor_document,
)
from tests.core_editor_fixtures import modern_draft, read_modern_entries


def group():
    return {
        "client_group": "two-path-egress", "type": "round-robin",
        "client_chains": [
            {"chain": [{"name": "edge-a", "address": "edge-a.example.org:1080",
                        "protocol": {"type": "socks", "password": "unpublished-password-a"}}]},
            {"chain": [{"name": "edge-b", "address": "edge-b.example.org:1080",
                        "protocol": {"type": "socks", "password": "unpublished-password-b"}}]},
        ],
    }


def test_native_dns_only_exposes_identity_and_count():
    source = local_proxy_entry("my-socks", "socks", 31043, "operator", "private-credential")
    updated = update_listener_dns([source], "my-socks", [
        "udp://1.1.1.1:53", "udp://[2606:4700:4700::1111]:53",
    ])
    assert updated[0]["dns"] == {"servers": ["udp://1.1.1.1:53", "udp://[2606:4700:4700::1111]:53"]}
    assert "dns" not in source
    projected = public_listener_dns(updated)
    assert projected == [{"name": "my-socks", "protocol": "socks", "configured": True,
                          "server_count": 2, "editable": True}]
    for secret in ("1.1.1.1", "2606", "private-credential"):
        assert secret not in str(projected)
    removed = update_listener_dns(updated, "my-socks", None)
    assert removed == [source]
    assert updated[0]["dns"]["servers"][0] == "udp://1.1.1.1:53"

    imported = [{**source, "dns": {"servers": ["udp://1.1.1.1:53"], "future_secret": "future"}}]
    assert public_listener_dns(imported)[0]["editable"] is False
    assert public_listener_dns(imported)[0]["server_count"] is None
    with pytest.raises(ValueError, match="unsupported"):
        update_listener_dns(imported, "my-socks", None)


@pytest.mark.parametrize("servers", [
    [], ["udp://8.8.8.8:53"] * 2, ["8.8.8.8"], ["udp://8.8.8.8:0"],
    ["https://user@1.1.1.1/dns-query"], ["udp://localhost:53"], ["udp://10.0.0.1:53/path"],
    ["udp://[2606:4700:4700::1111]:53?x=1"], ["udp://127.0.0.1:53#x"],
    ["udp://001.001.001.001:53"], ["udp://1.1.1.1:53", "udp://10.0.0.1:53"] * 9,
])
def test_native_dns_rejects_malformed_or_ambiguous_resolver_maps(servers):
    with pytest.raises(ValueError):
        update_listener_dns([local_proxy_entry("my-socks", "socks", 31044, "u", "p")],
                            "my-socks", servers)


def test_json_v1_accepts_doh_paths_and_nondefault_udp_ports():
    resolvers = ["udp://8.8.8.8:54", "https://1.1.1.1/dns-query"]
    entries = [local_proxy_entry("my-socks", "socks", 31044, "u", "p")]
    assert update_listener_dns(entries, "my-socks", resolvers)[0]["dns"]["servers"] == resolvers


def test_native_url_test_is_native_and_private():
    entries = [group()]
    probe = {"url": "https://probe.example.org/generate_204", "interval": 300,
             "timeout": 5000, "tolerance": 50, "lazy": True}
    changed = change_native_group_policy(entries, "two-path-egress", "url-test", None, probe)
    assert changed[0]["type"] == "url-test"
    for field, value in probe.items():
        assert changed[0][field] == value
    assert entries[0]["type"] == "round-robin"
    summary = public_native_routes(changed)
    assert summary["groups"][0]["probe_configured"] is True
    assert summary["groups"][0]["editable_policy"] is True
    assert probe["url"] not in str(summary)
    assert "unpublished-password" not in str(summary)
    reverted = change_native_group_policy(changed, "two-path-egress", "selector", "edge-a")
    assert reverted[0]["type"] == "selector"
    assert reverted[0]["default"] == "edge-a"
    assert all(key not in reverted[0] for key in probe)
    assert reverted[0]["client_chains"] == entries[0]["client_chains"]
    for bad_probe in (
        None,
        {**probe, "url": "http://probe.example.org"},
        {**probe, "url": "https://localhost"},
        {**probe, "url": "https://user:pass@probe.example.org/"},
        {**probe, "url": "https://127.0.0.1/"},
        {**probe, "interval": 0},
        {**probe, "lazy": 1},
        {**probe, "tolerance": 50000},
    ):
        with pytest.raises(ValueError):
            change_native_group_policy(entries, "two-path-egress", "url-test", None, bad_probe)


def test_partial_url_test_policy_preserves_stored_https_target_and_other_options():
    probe = {"url": "https://probe.example.org/generate_204", "interval": 300,
             "timeout": 5000, "tolerance": 50, "lazy": True}
    created = change_native_group_policy([group()], "two-path-egress", "url-test", None, probe)
    patch = {"url": None, "interval": 90, "timeout": None, "tolerance": None, "lazy": None}
    updated = change_native_group_policy(created, "two-path-egress", "url-test", None, patch)
    assert updated[0]["url"] == probe["url"]
    assert updated[0]["interval"] == 90
    assert updated[0]["timeout"] == 5000
    assert updated[0]["tolerance"] == 50
    assert updated[0]["lazy"] is True
    assert updated[0]["client_chains"] == created[0]["client_chains"]
    assert created[0]["interval"] == 300
    assert probe["url"] not in str(public_native_routes(updated))
    with pytest.raises(ValueError):
        change_native_group_policy([group()], "two-path-egress", "url-test", None, patch)


def test_editor_dns_and_url_test_are_strictly_typed():
    with pytest.raises(ValidationError):
        EditorDocumentInput(expected_revision=1, group_policies=[{
            "name": "two-path-egress", "strategy": "url-test", "default": None,
        }])
    with pytest.raises(ValidationError):
        EditorDocumentInput(expected_revision=1, group_policies=[{
            "name": "two-path-egress", "strategy": "round-robin", "url": "https://probe.example.org",
        }])
    partial = EditorDocumentInput(expected_revision=1, group_policies=[{
        "name": "two-path-egress", "strategy": "url-test", "interval": 30,
    }])
    assert partial.group_policies[0].url is None
    assert partial.group_policies[0].interval == 30
    with pytest.raises(ValidationError):
        EditorDocumentInput(expected_revision=1, dns_changes=[{
            "operation": "listener_dns_set", "name": "my-socks", "servers": [], "future_secret": "x",
        }])
    with pytest.raises(ValidationError):
        EditorDocumentInput(expected_revision=1, dns_changes=[{
            "operation": "listener_dns_remove", "name": "my-socks", "servers": ["udp://1.1.1.1:53"],
        }])


def test_dns_url_test_and_native_group_save_atomically_under_single_cas(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    async def exercise():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'dns-url-test.db'}")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with sessions() as db:
                saved = await modern_draft(db, "DNS and URL-test")
                identifier = saved["id"]
                original = [local_proxy_entry("my-socks", "socks", 31043, "user", "raw-password"), group()]
                appended = await native_fields.append_saved_native_entries(db, identifier, 1, original)
                assert appended["revision"] == 2

                dns = {"operation": "listener_dns_set", "name": "my-socks",
                       "servers": ["udp://1.1.1.1:53", "udp://8.8.8.8:53"]}
                probe = {"name": "two-path-egress", "strategy": "url-test", "default": None,
                         "url": "https://probe.example.org/generate_204", "interval": 300,
                         "timeout": 5000, "tolerance": 50, "lazy": False}
                body = EditorDocumentInput(expected_revision=2, dns_changes=[dns], group_policies=[probe])
                preview = await preview_blazecore_editor_document(UUID(identifier), body, db, None)
                assert preview["revision"] == 2
                assert preview["dns"]["listeners"][0]["configured"]
                assert preview["dns"]["listeners"][0]["server_count"] == 2
                assert preview["routing_graph"]["groups"][0]["strategy"] == "url-test"
                assert preview["routing_graph"]["groups"][0]["probe_configured"]
                for secret in ("raw-password", "1.1.1.1", "8.8.8.8", "probe.example.org", "unpublished-password"):
                    assert secret not in str(preview)
                assert (await repository.saved_row(db, identifier))["revision"] == 2
                changed = await save_blazecore_editor_document(UUID(identifier), body, db, None)
                assert changed["revision"] == 3
                row = await repository.saved_row(db, identifier)
                encrypted = row["encrypted_native_config"]
                for secret in ("raw-password", "1.1.1.1", "probe.example.org", "unpublished-password"):
                    assert secret not in encrypted
                native = read_modern_entries(encrypted)
                assert native[0]["protocol"]["password"] == "raw-password"
                assert native[0]["dns"]["servers"] == dns["servers"]
                assert native[1]["type"] == "url-test" and native[1]["url"] == probe["url"]
                assert native[1]["client_chains"] == original[1]["client_chains"]
                metadata = await get_blazecore_listener_dns(UUID(identifier), db, None)
                assert metadata["listeners"][0]["server_count"] == 2
                assert "8.8.8.8" not in str(metadata)
                with pytest.raises(HTTPException) as stale:
                    await save_blazecore_editor_document(UUID(identifier), body, db, None)
                assert stale.value.status_code == 409

                bad = EditorDocumentInput(expected_revision=3,
                    dns_changes=[dns, dns], group_policies=[{
                        "name": "two-path-egress", "strategy": "selector", "default": "edge-a",
                    }])
                with pytest.raises(HTTPException) as invalid:
                    await preview_blazecore_editor_document(UUID(identifier), bad, db, None)
                assert invalid.value.status_code == 422
                assert (await repository.saved_row(db, identifier))["revision"] == 3
                undo = EditorDocumentInput(expected_revision=3,
                    dns_changes=[{"operation": "listener_dns_remove", "name": "my-socks"}],
                    group_policies=[{"name": "two-path-egress", "strategy": "selector", "default": "edge-a"}])
                restored = await save_blazecore_editor_document(UUID(identifier), undo, db, None)
                assert restored["revision"] == 4
                native = read_modern_entries((await repository.saved_row(db, identifier))["encrypted_native_config"])
                assert "dns" not in native[0]
                assert "url" not in native[1]
                assert native[1]["default"] == "edge-a"
                assert not await repository.list_assignments(db, identifier)
        finally:
            await engine.dispose()
    asyncio.run(exercise())
