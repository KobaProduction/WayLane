"""Registered reusable-block endpoints preserve ACLs, visible revisions and write-only bodies."""

import asyncio

from cryptography.fernet import Fernet
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.db.base import Base, get_db
from app.models.admin import AdminDetails, AdminRoleData
from app.routers.authentication import get_current
from app.routers.composable_presets import router

_PRIVATE = "synthetic-preset-admin-private-canary"


def test_reusable_block_http_fences_names_revisions_and_references(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def exercise():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'preset-admin.db'}")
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
        url = "/api/composable-presets"
        body = {"name": "  Reusable  ", "kind": "synthetic", "engine": "any", "document": {"opaque": _PRIVATE}}
        try:
            async with engine.begin() as conn:
                await conn.run_sync(Base.metadata.create_all)
            async with AsyncClient(transport=ASGITransport(app=app), base_url="http://fixture") as http:
                assert (await http.get(url)).json() == []
                assert (await http.get(url + "/capabilities")).status_code == 200
                assert (await http.post(url, json=body)).status_code == 403
                actor = owner
                assert (await http.post(url, json={**body, "name": " "})).status_code == 422
                made = await http.post(url, json=body)
                assert made.status_code == 201 and _PRIVATE not in made.text
                assert made.json()["revision"] == 1 and made.json()["name"] == "Reusable"
                assert not {"encrypted_document", "document"} & made.json().keys()
                identifier = made.json()["id"]
                entry = f"{url}/{identifier}"
                pair = url + "/tls/c57a8b26-07aa-4073-98b4-74381c8bb92d/blazecore-pair"
                duplicate = await http.post(url, json=body)
                assert duplicate.status_code == 409 and _PRIVATE not in duplicate.text
                assert duplicate.json()["detail"] == "Block name already exists for this engine"
                child = await http.post(url, json={
                    **body, "name": "Dependent", "document": f"%preset:block:{identifier}%",
                })
                assert child.status_code == 201
                actor = reader
                assert (await http.get(entry)).json() == made.json()
                impact = await http.get(entry + "/impact")
                assert impact.status_code == 200 and _PRIVATE not in impact.text
                assert impact.json()["count"] == 1
                assert impact.json()["runtime_state"] == "not_queued"
                update = {**body, "expected_revision": 1}
                assert (await http.put(entry, json=update)).status_code == 403
                assert (await http.delete(entry, params={"expected_revision": 1})).status_code == 403
                assert (await http.post(pair)).status_code == 403
                actor = owner
                assert (await http.post(pair)).status_code == 422
                assert (await http.put(entry, json={**update, "kind": "changed"})).status_code == 409
                assert (await http.delete(entry, params={"expected_revision": 1})).status_code == 409
                updated = await http.put(entry, json=update)
                assert updated.status_code == 200 and _PRIVATE not in updated.text
                assert updated.json()["revision"] == 2
                assert (await http.put(entry, json=update)).status_code == 409
                child_url = f"{url}/{child.json()['id']}"
                assert (await http.delete(child_url, params={"expected_revision": 1})).status_code == 204
                assert (await http.delete(entry, params={"expected_revision": 1})).status_code == 409
                assert (await http.delete(entry, params={"expected_revision": 2})).status_code == 204
                assert (await http.get(entry)).status_code == 404
        finally:
            await engine.dispose()

    asyncio.run(exercise())
