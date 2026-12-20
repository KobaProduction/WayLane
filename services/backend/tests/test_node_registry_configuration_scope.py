"""One shared infrastructure setting, never an operator credential editor per node."""

import pytest

from tests.node_registry_fixture import node_http


@pytest.mark.asyncio
async def test_node_registry_settings_are_not_public_per_node(tmp_path):
    async with node_http(tmp_path) as client:
        namespace = "/api/node-registry"
        created = await client.post(f"{namespace}/classic")
        assert created.status_code == 201
        node = f"{namespace}/nodes/{created.json()['node_uuid']}"
        for method, suffix in (("GET", ""), ("PUT", ""), ("DELETE", ""), ("PUT", "/default")):
            retired = await client.request(method, f"{node}/registries{suffix}")
            assert retired.status_code == 404
        assert (await client.get(node)).status_code == 200
        shared = await client.get(f"{namespace}/tokens/ghcr")
        assert shared.status_code == 200
        assert shared.json()["configured"] is False
        schema = (await client.get("/openapi.json")).json()["paths"]
        assert not any(path.endswith(("/registries", "/registries/default")) for path in schema)
        assert set(schema[f"{namespace}/tokens/ghcr"]) == {"get", "put", "delete"}


@pytest.mark.asyncio
async def test_key_check_is_global_write_only_and_clears_on_removal(tmp_path, monkeypatch):
    from cryptography.fernet import Fernet

    from app.node_oci_settings.adapters import ghcr

    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    checked = []

    async def probe(client, key, repo):
        checked.append(repo)
        assert key.username == "fixture"
        return "allowed" if repo == ghcr.GHCR_NODE_REPOSITORY else "denied"

    monkeypatch.setattr(ghcr, "probe_package", probe)
    async with node_http(tmp_path) as client:
        path = "/api/node-registry/tokens/ghcr"
        assert (await client.post(path + "/check")).json()["node"] == "unconfigured"
        body = {"username": "fixture", "token": "test-key-not-real"}
        saved = await client.put(path, json=body)
        assert saved.status_code == 200 and body["token"] not in saved.text
        check = await client.post(path + "/check")
        assert check.json() == {"node": "allowed", "blazecore": "denied"}
        assert "no-store" in check.headers["cache-control"]
        assert set(checked) == {ghcr.GHCR_NODE_REPOSITORY, ghcr.BLAZE_REPOSITORY}
        assert not (await client.delete(path)).json()["configured"]
        assert (await client.post(path + "/check")).json()["blazecore"] == "unconfigured"
        assert len(checked) == 2


@pytest.mark.asyncio
@pytest.mark.parametrize(("status", "expected"), [(200, "allowed"), (403, "denied"), (404, "missing"), (307, "unavailable")])
async def test_ghcr_probe_checks_access_without_following_registry_redirects(monkeypatch, status, expected):
    import httpx

    from app.node_oci_settings.adapters import ghcr

    async def grant(*_):
        return "package-grant"

    def registry(request):
        assert request.url.host == "ghcr.io"
        assert request.url.path == "/v2/kobaproduction/blazecore/tags/list"
        assert request.headers["authorization"] == "Bearer package-grant"
        return httpx.Response(status, headers={"Location": "https://third-party.invalid/"})

    monkeypatch.setattr(ghcr, "exchange", grant)
    async with httpx.AsyncClient(transport=httpx.MockTransport(registry), follow_redirects=True) as client:
        assert await ghcr.probe_package(client, object(), ghcr.BLAZE_REPOSITORY) == expected
