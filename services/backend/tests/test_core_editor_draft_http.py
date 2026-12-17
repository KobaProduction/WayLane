"""Check the real FastAPI/SQL composition, revision fences and protected JSON endpoints."""

import asyncio

from cryptography.fernet import Fernet

from app.routers.saved_core_configs import router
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
                assert stale.status_code == 409 and "reload editor" in stale.json()["detail"]

    asyncio.run(exercise())
