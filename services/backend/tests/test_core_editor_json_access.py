"""Only owner JSON requests may return plain material, and never cache it."""

from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from app.db.base import get_db
from app.routers import authentication, core, saved_core_configs
from app.routers.authentication import get_current


@pytest.mark.asyncio
async def test_owner_json_http_boundaries(monkeypatch):
    app = FastAPI()
    app.include_router(core.router)
    app.include_router(saved_core_configs.router)
    actor = SimpleNamespace(is_owner=False)
    app.dependency_overrides[get_current] = lambda: actor
    app.dependency_overrides[get_db] = lambda: None

    async def source(db, draft, *, render):
        return {"revision": draft.revision, "document": {"password": "resolved" if render else "inline"}}

    monkeypatch.setattr(saved_core_configs.draft_editor, "owner_json", source)
    blaze = "/api/core-configurations/blazecore/new/editor-document/json"
    cases = [
        (blaze, {"expected_revision": 1}, "inline"),
        (blaze + "?render=true", {"expected_revision": 1}, "resolved"),
        ("/api/core/new/editor-document/preview", {"config": {"password": "inline"}}, "inline"),
    ]
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        for path, body, expected in cases:
            actor.is_owner = False
            denied = await client.post(path, json=body)
            assert denied.status_code == 403 and expected not in denied.text
            actor.is_owner = True
            response = await client.post(path, json=body)
            assert response.status_code == 200
            assert response.headers["cache-control"] == "no-store"
            assert response.json()["document"]["password"] == expected

@pytest.mark.asyncio
async def test_core_editor_permission_cannot_submit_native_steps(monkeypatch):
    app = FastAPI()
    app.include_router(saved_core_configs.router)
    app.dependency_overrides[get_current] = lambda: SimpleNamespace(is_owner=False)
    app.dependency_overrides[get_db] = lambda: None
    monkeypatch.setattr(authentication, "enforce_permission", lambda *args: None)
    root = "/api/core-configurations/blazecore/"
    path = root + "00000000-0000-0000-0000-000000000001/editor-document"
    body = {"expected_revision": 1, "name": "Test", "json_steps": [{"native": True, "document": {"version": 1}}]}
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        for method, url in [("POST", root + "new/editor-document"), ("PUT", path), ("POST", path + "/preview")]:
            result = await client.request(method, url, json=body)
            assert result.status_code == 403
            assert "owner" in result.json()["detail"]
