"""Protected saved Native JSON permits explicit full replacement without reading old secrets."""

import asyncio
import json
from uuid import uuid4

import pytest
from cryptography.fernet import Fernet
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core_configs_catalog.adapters import editor as application, repository
from app.core_configs_catalog.domain import replace_native_operator_entry
from app.db.base import Base
from app.routers import core_catalog_fields_http as native_fields
from app.routers.saved_core_configs import NativeEntryReplaceInput
from tests.core_editor_fixtures import modern_draft, read_modern_entries


def fixture():
    return [
        {"name": "existing-socks", "address": "127.0.0.1:31083", "transport": "tcp",
         "protocol": {"type": "socks", "username": "old-user", "password": "synthetic-old-password"},
         "rules": [{"conditions": {"any_destination": True}, "action": "allow",
                    "client_chain": "reality-egress"}]},
        {"client_group": "reality-egress", "type": "selector", "default": "edge-a",
         "client_chains": [{"chain": [{"name": "edge-a", "address": "edge.example.org:443",
             "protocol": {"type": "reality", "public_key": "synthetic-reality-public",
                          "sni_hostname": "edge.example.org",
                          "protocol": {"type": "vless", "user_id": str(uuid4())}}}]}]},
    ]


def test_replace_only_one_explicitly_named_native_entry_and_preserve_other_secrets():
    entries = fixture()
    replacement = {**entries[0], "protocol": {"type": "socks", "username": "new-user", "password": "synthetic-new-password"}}
    changed = replace_native_operator_entry(entries, kind="listener", name="existing-socks", replacement=replacement)
    assert changed[1] == entries[1]
    assert changed[0] == replacement
    assert entries[0]["protocol"]["password"] == "synthetic-old-password"
    assert changed[0]["rules"][0]["client_chain"] == "reality-egress"
    for kind, name, payload in [('listener','missing',replacement),('listener','existing-socks',{**replacement,'name':'different'}),
                                ('group','reality-egress',replacement),('unrecognized','existing-socks',replacement)]:
        with pytest.raises(ValueError):
            replace_native_operator_entry(entries, kind=kind, name=name, replacement=payload)
    for placeholder in ("REPLACE_WITH_PASSWORD","%preset:block:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa%"):
        with pytest.raises(ValueError):
            replace_native_operator_entry(entries, kind='listener', name='existing-socks',
                                          replacement={**replacement,'protocol': {'type': 'socks','password':placeholder}})
    with pytest.raises(ValidationError):
        NativeEntryReplaceInput(expected_revision='1',entry=replacement)


def test_saved_native_replacement_cas_preserves_group_refs_and_no_node_side_effect(tmp_path, monkeypatch):
    monkeypatch.setenv('WAYLANE_TLS_SECRET_KEY',Fernet.generate_key().decode())
    async def exercise():
        engine=create_async_engine(f'sqlite+aiosqlite:///{tmp_path / "replace.db"}')
        async with engine.begin() as conn: await conn.run_sync(Base.metadata.create_all)
        sessions=async_sessionmaker(engine,expire_on_commit=False)
        try:
            async with sessions() as db:
                saved=await modern_draft(db,'Native protected replacement')
                entries=fixture()
                first=await native_fields.append_saved_native_entries(db,saved['id'],1,entries)
                assert first['revision']==2
                patch={**entries[1], 'client_chains': [{"chain": [{"name": "edge-b", "address": "replacement.example.org:443",
                    "protocol": {"type":"reality","public_key":"replacement-public",
                      "sni_hostname":"replacement.example.org", "protocol":{"type":"vless","user_id":str(uuid4())}}}]}],
                       'default':'edge-b'}
                rewritten=await native_fields.replace_saved_native_entry(db,saved['id'],2,'group','reality-egress',patch)
                assert rewritten['revision']==3
                with pytest.raises(application.SavedConfigurationError):
                    await native_fields.replace_saved_native_entry(db,saved['id'],2,'group','reality-egress',patch)
                row=await repository.saved_row(db,saved['id'])
                assert 'replacement-public' not in row['encrypted_native_config']
                actual=read_modern_entries(row['encrypted_native_config'])
                assert actual[1]==patch
                assert actual[0]==entries[0]
                assert actual[0]['rules'][0]['client_chain']=='reality-egress'
                assert len(await repository.list_assignments(db,saved['id']))==0
                assert json.dumps(actual,sort_keys=True)==json.dumps([entries[0],patch],sort_keys=True)
        finally:await engine.dispose()
    asyncio.run(exercise())
