"""Exercise ACL, no-write preview and actual binding transaction rollback."""

import asyncio

from cryptography.fernet import Fernet
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.composable_presets.adapters import create_block
from app.core_configs_catalog.adapters.repository import list_preset_bindings, saved_row
from app.db.base import Base, get_db
from app.models.admin import AdminDetails, AdminRoleData
from app.routers.authentication import get_current
from app.routers.saved_core_configs import router
from tests.core_editor_fixtures import modern_draft

_SECRET = "synthetic-binding-password-never-public"


def _protected_listener() -> dict:
    return {
        "name": "protected-proxy", "address": "127.0.0.1:31678", "transport": "tcp",
        "protocol": {"type": "socks", "username": "synthetic-binding-test", "password": _SECRET},
        "rules": [{
            "conditions": {"any_destination": True}, "action": "allow",
            "client_chain": {"protocol": {"type": "direct"}},
        }],
    }


def test_preview_is_read_only_and_attach_rolls_back_atomically(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def exercise():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'binding-http.db'}")
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        app = FastAPI()
        app.include_router(router)
        reader = AdminDetails(username="reader", role=AdminRoleData(permissions={"cores": {"read": True}}))
        owner = AdminDetails(username="owner", role=AdminRoleData(is_owner=True))
        actor = AdminDetails(username="unscoped", role=AdminRoleData())

        async def db_override():
            async with sessions() as db:
                yield db

        app.dependency_overrides[get_db] = db_override
        app.dependency_overrides[get_current] = lambda: actor
        try:
            async with engine.begin() as conn:
                await conn.run_sync(Base.metadata.create_all)
            async with sessions() as db:
                saved = await modern_draft(db, "Binding HTTP fixture")
                block = await create_block(
                    db, engine="blazecore", kind="native.listener", name="Safe label",
                    document=_protected_listener(),
                )
            core_id, block_id = saved["id"], block["id"]
            body = {"block_id": block_id, "expected_revision": 1, "expected_block_revision": 1, "pin": True}
            url = f"/api/core-configurations/blazecore/{core_id}/preset-bindings"

            async with AsyncClient(transport=ASGITransport(app=app), base_url="http://fixture") as http:
                assert (await http.get(url)).status_code == 403
                assert (await http.post(url + "/preview", json=body)).status_code == 403
                actor = reader
                workspace = await http.get(url)
                assert workspace.status_code == 200 and _SECRET not in workspace.text
                assert set(workspace.json()) == {"config_id", "revision", "targets", "bindings", "candidates"}
                assert workspace.json()["revision"] == 1 and workspace.json()["bindings"] == []
                preview = await http.post(url + "/preview", json=body)
                assert preview.status_code == 200 and _SECRET not in preview.text
                assert preview.json()["runtime_state"] == "not_queued"
                assert preview.json()["added_entries"] == [{"name": "protected-proxy", "kind": "listener"}]
                assert (await http.post(url, json=body)).status_code == 403
                assert (await http.delete(url + "/" + block_id, params={"expected_revision": 1})).status_code == 403
                async with sessions() as db:
                    assert (await saved_row(db, core_id))["revision"] == 1
                    assert await list_preset_bindings(db, core_id) == []
                    await db.execute(text("""
                        CREATE TRIGGER reject_attachment BEFORE INSERT ON blazecore_preset_bindings
                        BEGIN SELECT RAISE(ABORT, 'fixture insert rejected'); END
                    """))
                    await db.commit()

                actor = owner
                failed = await http.post(url, json=body)
                assert failed.status_code == 409
                assert failed.json()["detail"] == "Preset was already attached or Core was removed"
                assert _SECRET not in failed.text and "fixture insert rejected" not in failed.text
                async with sessions() as db:
                    assert (await saved_row(db, core_id))["revision"] == 1
                    assert await list_preset_bindings(db, core_id) == []
                    await db.execute(text("DROP TRIGGER reject_attachment"))
                    await db.commit()

                attached = await http.post(url, json=body)
                assert attached.status_code == 201 and _SECRET not in attached.text
                assert attached.json()["core_revision"] == 2 and attached.json()["pinned_revision"] == 1
                assert (await http.delete(url + "/" + block_id, params={"expected_revision": 1})).status_code == 409
                detached = await http.delete(url + "/" + block_id, params={"expected_revision": 2})
                assert detached.status_code == 200 and detached.json()["revision"] == 3
                assert detached.json()["runtime_state"] == "not_queued"
        finally:
            await engine.dispose()

    asyncio.run(exercise())
