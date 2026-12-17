"""Verify the saved catalog lifecycle at the actual FastAPI entry points."""

import asyncio
from uuid import uuid4

from cryptography.fernet import Fernet

from app.routers.saved_core_configs import router
from tests.node_registry_fixture import node_http

BASE = "/api/core-configurations/blazecore"


def test_modern_catalog_rename_copy_delete_requires_exact_revision(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def exercise():
        async with node_http(tmp_path, extra_routers=[router]) as http:
            blank = await http.get(f"{BASE}/new")
            assert blank.status_code == 200 and blank.json()["editor_format"] == "json-v1"
            created = await http.post(f"{BASE}/new/editor-document", json={"expected_revision": 1, "name": "First"})
            assert created.status_code == 201, created.text
            identifier = created.json()["id"]
            original = f"{BASE}/{identifier}"
            renamed = await http.patch(original, json={"name": "  Reviewed  ", "expected_revision": 1})
            assert renamed.status_code == 200
            assert renamed.json() == {"id": identifier, "revision": 2, "name": "Reviewed"}
            stale = await http.patch(original, json={"name": "Wrong", "expected_revision": 1})
            assert stale.status_code == 409 and stale.json()["detail"] == "Saved configuration changed or was removed"

            stale_copy = await http.post(original + "/copy", json={"name": "Wrong copy", "expected_revision": 1})
            assert stale_copy.status_code == 409
            conflict = await http.post(original + "/copy", json={"name": "Reviewed", "expected_revision": 2})
            assert conflict.status_code == 409 and conflict.json()["detail"] == "Configuration name already exists"
            copied = await http.post(original + "/copy", json={"name": " Second ", "expected_revision": 2})
            assert copied.status_code == 201, copied.text
            target = copied.json()
            assert target["name"] == "Second" and target["revision"] == 1 and target["id"] != identifier
            copied_url = f"{BASE}/{target['id']}"
            inventory = await http.get(copied_url + "/assignments")
            assert inventory.json() == {"items": [], "count": 0, "targets": [], "blocked": []}
            listing = await http.get(BASE)
            assert [(x["name"], x["revision"]) for x in listing.json()["items"]] == [("Reviewed", 2), ("Second", 1)]
            for response in (listing, copied, await http.get(copied_url)):
                assert response.is_success and "encrypted_native_config" not in response.text

            stale_delete = await http.delete(copied_url, params={"expected_revision": 2})
            assert stale_delete.status_code == 409
            assert (await http.delete(copied_url, params={"expected_revision": 1})).status_code == 204
            assert (await http.get(copied_url)).status_code == 404
            assert (await http.get(original)).json()["revision"] == 2

    asyncio.run(exercise())


def test_legacy_inventory_stays_read_only_and_an_unavailable_node_cannot_be_captured(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def exercise():
        async with node_http(tmp_path, extra_routers=[router]) as http:
            old = await http.post(BASE, json={"name": "Existing format"})
            assert old.status_code == 201
            url = f"{BASE}/{old.json()['id']}"
            assert (await http.get(url)).json()["editor_format"] == "unsupported"
            assert (await http.get(url + "/assignments")).json() == {"items": [], "count": 0}
            denied = await http.post(BASE + "/from-node", json={"name": "Unavailable", "node_uuid": str(uuid4())})
            assert denied.status_code == 409
            assert denied.json()["detail"] == "Node must have an applied native BlazeCore profile"
            assert (await http.get(BASE)).json()["count"] == 1

    asyncio.run(exercise())
