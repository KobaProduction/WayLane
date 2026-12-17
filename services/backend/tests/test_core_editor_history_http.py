"""Registered history endpoints preserve ACLs, archive fencing and protected restore."""

import asyncio

from cryptography.fernet import Fernet
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core_configs_catalog.adapters import repository
from app.core_configs_catalog.adapters.document import encode_source
from app.core_editor_draft import adapters as draft_editor
from app.db import editor_history
from app.db.base import Base, get_db
from app.models.admin import AdminDetails, AdminRoleData
from app.routers.authentication import get_current
from app.routers.core import router


def test_history_restore_is_revision_fenced_and_never_queues_or_exposes_blaze_snapshot(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def exercise():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'history-http.db'}")
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        app = FastAPI()
        app.include_router(router)
        reader = AdminDetails(username="reader", role=AdminRoleData(permissions={"cores": {"read": True}}))
        owner = AdminDetails(username="owner", role=AdminRoleData(is_owner=True))
        actor = reader

        async def db_override():
            async with sessions() as db:
                yield db

        app.dependency_overrides[get_db] = db_override
        app.dependency_overrides[get_current] = lambda: actor
        try:
            async with engine.begin() as conn:
                await conn.run_sync(Base.metadata.create_all)
            archived = {"name": "Previous", "graph": encode_source([])}
            async with sessions() as db:
                current = await draft_editor.update_saved_editor_document(
                    db, "new", 1, name="Current", inbound_changes=[{
                        "operation": "local_proxy_create", "name": "fixture-local", "kind": "socks",
                        "port": 32082, "username": "fixture", "password": "private-fixture",
                    }],
                )
                assert current["revision"] == 2
                identifier = current["id"]
                await editor_history.remember(db, identifier, 1, archived)
                await db.commit()
            url = f"/api/cores/history/blazecore/{identifier}"
            async with AsyncClient(transport=ASGITransport(app=app), base_url="http://fixture") as http:
                assert (await http.get(url)).status_code == 403
                assert (await http.get(url + "/1/draft")).status_code == 403
                assert (await http.post(url + "/1/restore", params={"expected_revision": 2})).status_code == 403
                actor = owner
                versions = (await http.get(url)).json()
                assert len(versions) == 1 and set(versions[0]) == {"revision", "created_at"}
                assert (await http.get(url + "/1/draft")).json() == {"name": "Previous"}
                unknown = await http.post("/api/cores/history/xray/not-an-id/1/restore",
                                          params={"expected_revision": 2})
                assert unknown.status_code == 404 and unknown.json()["detail"] == "Revision unavailable"
                stale = await http.post(url + "/1/restore", params={"expected_revision": 1})
                assert stale.status_code == 409 and stale.json()["detail"] == "Configuration changed"
                restored = await http.post(url + "/1/restore", params={"expected_revision": 2})
                assert restored.status_code == 200 and restored.json() == {"revision": 3}
                assert (await http.post(url + "/1/restore", params={"expected_revision": 2})).status_code == 409
            async with sessions() as db:
                saved = await repository.saved_row(db, identifier)
                assert saved["revision"] == 3 and saved["name"] == "Previous"
                assert await editor_history.snapshot(db, f"blazecore:{identifier}", 1) == archived
                assert await repository.list_assignments(db, identifier) == []
        finally:
            await engine.dispose()

    asyncio.run(exercise())
