"""Check the real FastAPI/SQL composition, revision fences and protected JSON endpoints."""

import asyncio

import pytest
from cryptography.fernet import Fernet
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.core_configs_catalog.adapters import repository
from app.core_configs_catalog.adapters.document import modern_entries
from app.db import editor_history
from app.db.base import Base, get_db
from app.db.models import node_agent_blazecore_desired, node_agent_blazecore_profiles
from app.models.admin import AdminDetails, AdminRoleData
from app.routers.authentication import get_current
from app.routers.saved_core_configs import router
from app.tls_material.adapters.vault import encrypt_private_key
from tests.database import isolated_engine
from tests.node_registry_fixture import node_http


def test_preview_is_not_a_write_and_stale_draft_is_rejected_over_http(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def exercise():
        prefix = "/api/core-configurations/blazecore"
        async with node_http(tmp_path, extra_routers=[router]) as http:
            initial = await http.post(f"{prefix}/new/editor-document", json={"expected_revision": 1, "name": "First"})
            assert initial.status_code == 201, initial.text
            path = prefix + "/" + initial.json()["id"]
            receipt = await http.post(path + "/editor-document/preview", json={"expected_revision": 1})
            assert receipt.status_code == 200 and receipt.json()["revision"] == 1
            view = await http.get(path + "/protected-json")
            assert view.status_code == 200 and view.json()["document"] == {"version": 1, "inbounds": {}}
            safe = await http.put(path + "/protected-json",
                                  json={"expected_revision": 1, "document": view.json()["document"]})
            assert safe.status_code == 200 and safe.json()["unchanged"] is True
            renamed = await http.put(path + "/editor-document", json={"expected_revision": 1, "name": "Second"})
            assert renamed.status_code == 200 and renamed.json()["revision"] == 2
            assert renamed.json()["editor_format"] == "json-v1"
            for method, suffix in [(http.post, "/editor-document/preview"), (http.put, "/editor-document")]:
                stale = await method(path + suffix, json={"expected_revision": 1})
                assert stale.status_code == 409 and stale.json()["detail"] == {"code": "document_revision_conflict"}

    asyncio.run(exercise())



def test_saved_and_draft_inbounds_share_safe_projection(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def exercise():
        prefix = "/api/core-configurations/blazecore"
        async with node_http(tmp_path, extra_routers=[router]) as http:
            created = await http.post(prefix + "/new/editor-document", json={
                "expected_revision": 1, "name": "Fresh core",
                "inbound_changes": [{"operation": "local_proxy_create", "name": "fixture-local",
                                     "kind": "socks", "port": 32082, "username": "fixture-private-user",
                                     "password": "fixture-private-secret"}],
            })
            assert created.status_code == 201, created.text
            path = prefix + "/" + created.json()["id"]
            read = await http.get(path + "/inbounds")
            preview = await http.post(path + "/editor-document/preview", json={"expected_revision": 2})
            assert read.status_code == preview.status_code == 200
            snapshot, draft = read.json(), preview.json()["inbounds"]
            assert snapshot | {"dependencies": snapshot.get("dependencies", {})} == draft
            assert snapshot["revision"] == 2 and snapshot["proxies"][0]["name"] == "fixture-local"
            expanded = await http.post(path + "/editor-document/preview", json={
                "expected_revision": 2, "inbound_changes": [{
                    "operation": "local_proxy_update", "name": "fixture-local",
                    "users": [{"source": 0}, {"username": "second-login", "password": "second-secret"}],
                }],
            })
            assert expanded.status_code == 200
            assert expanded.json()["inbounds"]["proxies"][0]["account_count"] == 2
            for response in (read, preview, expanded):
                assert "fixture-private-user" not in response.text and "fixture-private-secret" not in response.text
                assert "second-login" not in response.text and "second-secret" not in response.text

    asyncio.run(exercise())


def test_modern_draft_http_keeps_archive_acl_and_cas_without_applying(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def exercise():
        engine = isolated_engine()
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        app = FastAPI()
        app.include_router(router)
        owner = AdminDetails(username="owner", role=AdminRoleData(is_owner=True))
        actor = owner

        async def db_override():
            async with sessions() as db:
                yield db

        def apply_is_forbidden(*args, **kwargs):
            pytest.fail("A saved Draft must not apply to a Node")

        app.dependency_overrides[get_db] = db_override
        app.dependency_overrides[get_current] = lambda: actor
        from app.blazecore_native_gate import adapters

        monkeypatch.setattr(adapters, "set_native_editor", apply_is_forbidden)
        try:
            async with engine.begin() as conn:
                await conn.run_sync(Base.metadata.create_all)
            prefix = "/api/core-configurations/blazecore"
            async with AsyncClient(transport=ASGITransport(app=app), base_url="http://fixture") as http:
                created = await http.post(prefix + "/new/editor-document", json={
                    "expected_revision": 1, "name": "Modern draft", "inbound_changes": [{
                        "operation": "local_proxy_create", "name": "fixture-local", "kind": "socks",
                        "port": 32082, "username": "fixture-user", "password": "old-fixture-password",
                    }],
                })
                assert created.status_code == 201 and created.json()["revision"] == 2, created.text
                config_id = created.json()["id"]
                document = f"blazecore:{config_id}"
                path = f"{prefix}/{config_id}/editor-document"
                async with sessions() as db:
                    before = await repository.saved_row(db, config_id)
                    assert await editor_history.versions(db, document) == []

                revision = 2
                patch = {"operation": "local_proxy_update", "name": "fixture-local",
                         "port": 32083, "password": "new-fixture-password"}
                actor = AdminDetails(username="reader", role=AdminRoleData(permissions={"cores": {"read": True}}))
                denied = await http.put(path, json={"expected_revision": revision, "inbound_changes": [patch]})
                assert denied.status_code == 403
                actor = owner
                stale = await http.put(path, json={"expected_revision": 1, "inbound_changes": [patch]})
                assert stale.status_code == 409 and stale.json()["detail"] == {"code": "document_revision_conflict"}
                async with sessions() as db:
                    assert (await repository.saved_row(db, config_id))["encrypted_native_config"] == before[
                        "encrypted_native_config"
                    ]
                    assert await editor_history.versions(db, document) == []

                saved = await http.put(path, json={"expected_revision": revision, "inbound_changes": [patch]})
                assert saved.status_code == 200 and saved.json()["revision"] == 3, saved.text
                assert saved.json()["editor_format"] == "json-v1"
                assert all(secret not in saved.text for secret in ("fixture-user", "old-fixture-password", "new-fixture-password"))
                unchanged = await http.put(path, json={"expected_revision": 3, "inbound_changes": [patch]})
                assert unchanged.status_code == 200 and unchanged.json()["unchanged"] is True

                async with sessions() as db:
                    current = await repository.saved_row(db, config_id)
                    assert current["revision"] == 3
                    listener, = modern_entries(current["encrypted_native_config"])
                    assert listener["address"] == "127.0.0.1:32083"
                    assert listener["protocol"]["password"] == "new-fixture-password"
                    assert await editor_history.snapshot(db, document, 2) == {
                        "name": before["name"], "graph": before["encrypted_native_config"],
                    }
                    pilot = await repository.create_empty_saved(db, "Pilot content", encrypt_private_key("[]"))

                legacy = await http.put(f"{prefix}/{pilot['id']}/editor-document", json={"expected_revision": 1})
                assert legacy.status_code == 409
                assert legacy.json()["detail"] == "This profile is not a modern BlazeCore JSON v1 document"

                replace_entries = repository.replace_saved_entries

                async def another_writer_wins(db, source_id, expected_revision, *args, **kwargs):
                    async with sessions() as competing:
                        assert await repository.rename_saved(competing, source_id, expected_revision, "Other editor")
                    return await replace_entries(db, source_id, expected_revision, *args, **kwargs)

                monkeypatch.setattr(repository, "replace_saved_entries", another_writer_wins)
                lost = await http.put(path, json={"expected_revision": 3, "inbound_changes": [{**patch, "port": 32084}]})
                assert lost.status_code == 409 and lost.json()["detail"] == {"code": "document_revision_conflict"}
                async with sessions() as db:
                    winner = await repository.saved_row(db, config_id)
                    assert winner["revision"] == 4 and winner["name"] == "Other editor"
                    assert winner["encrypted_native_config"] == current["encrypted_native_config"]
                    assert [row["revision"] for row in await editor_history.versions(db, document)] == [3, 2]
                    assert (await db.execute(select(node_agent_blazecore_profiles))).first() is None
                    assert (await db.execute(select(node_agent_blazecore_desired))).first() is None
        finally:
            await engine.dispose()

    asyncio.run(exercise())

def test_new_draft_rolls_back_reserved_name_and_keeps_distinct_save_receipts(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def exercise():
        prefix = "/api/core-configurations/blazecore"
        body = {"expected_revision": 1, "name": "Reusable name"}
        async with node_http(tmp_path, extra_routers=[router]) as http:
            rejected = await http.post(prefix + "/new/editor-document", json={
                **body, "routing_links": [{"name": "missing", "mode": "group", "group_name": "absent"}],
            })
            assert rejected.status_code == 422
            listing = await http.get(prefix)
            assert listing.status_code == 200 and listing.json() == {"items": [], "count": 0}
            created = await http.post(prefix + "/new/editor-document", json=body)
            assert created.status_code == 201 and created.json()["revision"] == 1
            duplicate = await http.post(prefix + "/new/editor-document", json=body)
            assert duplicate.status_code == 409
            assert duplicate.json() == {"detail": "Saved document or preset binding conflict"}
            config_id = created.json()["id"]
            path = prefix + "/" + config_id
            editor = await http.put(path + "/editor-document", json={"expected_revision": 1})
            protected = await http.get(path + "/protected-json")
            assert protected.status_code == 200
            raw = await http.put(path + "/protected-json",
                                 json={"expected_revision": 1, "document": protected.json()["document"]})
            receipt = {"id": config_id, "name": "Reusable name", "revision": 1, "unchanged": True}
            assert editor.status_code == raw.status_code == 200
            assert editor.json() == {**receipt, "editor_format": "json-v1"}
            assert raw.json() == receipt

    asyncio.run(exercise())
