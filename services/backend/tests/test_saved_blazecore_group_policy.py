"""Outbounds strategy changes preserve native credentials and reject missing selector members."""

import asyncio
import json
from uuid import uuid4

import pytest
from cryptography.fernet import Fernet
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core_configs_catalog import application, repository
from app.core_configs_catalog.domain import change_native_group_policy, public_native_routes
from app.db.base import Base
from app.node_blazecore_native import decode_native_entries
from app.operation.tls_presets import decrypt_private_key


def native_group_fixture():
    return [{
        "client_group": "reality-egress", "type": "round-robin",
        "client_chains": [{"chain": [{
            "name": "first-edge", "address": "edge.example.org:443", "protocol": {
                "type": "reality", "public_key": "synthetic-reality-public",
                "sni_hostname": "edge.example.org", "protocol": {"type": "vless", "user_id": str(uuid4())},
            },
        }]}],
    }]


def test_group_policy_uses_only_existing_safe_names_and_cannot_copy_secrets_to_projection():
    entries = native_group_fixture()
    public = public_native_routes(entries)
    assert public["groups"][0]["members"] == ["first-edge"]
    assert public["groups"][0]["paths"] == [{"member": "first-edge", "hops": [["reality", "vless"]]}]
    assert public["groups"][0]["default"] is None
    assert public["groups"][0]["editable_policy"]
    assert "synthetic-reality-public" not in str(public)
    next_entries = change_native_group_policy(entries, "reality-egress", "selector", "first-edge")
    assert next_entries[0]["default"] == "first-edge"
    assert next_entries[0]["type"] == "selector"
    assert next_entries[0]["client_chains"] == entries[0]["client_chains"]
    assert "default" not in entries[0]
    back = change_native_group_policy(next_entries, "reality-egress", "round-robin", None)
    assert back[0]["type"] == "round-robin" and "default" not in back[0]


def test_group_policy_fails_closed_for_url_test_and_unnamed_client_chain():
    entries = native_group_fixture()
    for policy, default in [('selector','unregistered'),('selector',None),('round-robin','first-edge'),('url-test',None)]:
        with pytest.raises(ValueError):
            change_native_group_policy(entries, 'reality-egress', policy, default)
    with pytest.raises(ValueError):
        change_native_group_policy(entries, 'not-there', 'round-robin', None)
    unnamed = [dict(entries[0], client_chains=[{"chain": [{"address": "secret.example.org:443", "protocol": {"type": "socks"}}]}])]
    assert public_native_routes(unnamed)["groups"][0]["members"] == []
    with pytest.raises(ValueError):
        change_native_group_policy(unnamed, 'reality-egress', 'selector', 'some-member')
    imported = [dict(entries[0], type='url-test', url='https://probe.example.org')]
    assert public_native_routes(imported)["groups"][0]["editable_policy"] is True
    restored = change_native_group_policy(imported, 'reality-egress', 'round-robin', None)
    assert restored[0]["type"] == "round-robin"
    assert "url" not in restored[0]
    assert restored[0]["client_chains"] == imported[0]["client_chains"]


def test_saved_policy_cas_is_encrypted_and_does_not_assign_nodes(tmp_path, monkeypatch):
    monkeypatch.setenv('WAYLANE_TLS_SECRET_KEY', Fernet.generate_key().decode())
    async def exercise():
        engine = create_async_engine(f'sqlite+aiosqlite:///{tmp_path / "policy.db"}')
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine,expire_on_commit=False)
        try:
            async with sessions() as db:
                saved = await application.create_saved_configuration(db, 'Native egress policy')
                entries = native_group_fixture()
                first = await application.append_saved_native_entries(db,saved['id'],1,entries)
                assert first['revision'] == 2
                changed = await application.update_saved_native_group_policy(db,saved['id'],2,'reality-egress','selector','first-edge')
                assert changed['revision'] == 3
                with pytest.raises(application.SavedConfigurationError):
                    await application.update_saved_native_group_policy(db,saved['id'],2,'reality-egress','round-robin',None)
                row = await repository.saved_row(db,saved['id'])
                assert 'synthetic-reality-public' not in row['encrypted_native_config']
                parsed = decode_native_entries(row['encrypted_native_config'])
                assert parsed[0]['default'] == 'first-edge'
                assert parsed[0]['client_chains'] == entries[0]['client_chains']
                assert json.loads(decrypt_private_key(row['encrypted_native_config'])) == parsed
                assert len(await repository.list_assignments(db, saved['id'])) == 0
        finally: await engine.dispose()
    asyncio.run(exercise())


def test_group_topology_preserves_hop_order_without_leaking_addresses():
    entries = native_group_fixture()
    entry = entries[0]
    entry["client_chains"] = [{"chain": [
        {"name": "first-edge", "address": "internal-a.example.net:1080", "protocol": {"type": "socks"}},
        {"address": "internal-b.example.net:443", "protocol": {"type": "reality",
            "public_key": "synthetic-private-projection-sentinel", "protocol": {"type": "vless"}}},
        {"address": "internal-c.example.net:51820", "protocol": {"type": "wireguard"}},
    ]}]
    summary = public_native_routes(entries)
    assert summary["groups"][0]["paths"] == [{
        "member": "first-edge", "hops": [["socks"], ["reality", "vless"], ["wireguard"]],
    }]
    assert "internal-a.example.net" not in str(summary)
    assert "synthetic-private-projection-sentinel" not in str(summary)
