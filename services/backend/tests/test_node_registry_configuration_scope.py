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
