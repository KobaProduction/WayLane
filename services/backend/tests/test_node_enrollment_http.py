"""Exercise the discovery admin and node entry points against disposable local TimescaleDB."""

import asyncio
import secrets
from types import SimpleNamespace
from uuid import uuid4

import pytest

from tests.node_registry_fixture import node_http


def test_operator_discovers_renames_and_revokes_node_over_http(tmp_path):
    async def run():
        async with node_http(tmp_path) as client:
            invites, nodes = "/api/node-registry/discovery-tokens", "/api/node-registry/nodes"
            issued = await client.post(invites, json={"label": "isolated"})
            assert issued.status_code == 201
            token, key = issued.json()["discovery_token"], issued.json()["id"]
            assert issued.json()["expires_at"] is None
            node = str(uuid4())
            body = {"node_uuid": node, "display_name": "local fixture", "node_version": "0.1.0",
                    "node_secret": secrets.token_urlsafe(32)}
            join = await client.post("/api/node-control/enroll", json=body, headers={"x-discovery-token": token})
            assert join.status_code == 201 and join.json() == {"node_uuid": node, "status": "pending"}
            assert (await client.post(f"{nodes}/{node}/approve")).json()["status"] == "approved"
            assert (await client.patch(f"{nodes}/{node}", json={"display_name": "renamed"})).status_code == 200
            listed = (await client.get(nodes)).json()["nodes"][0]
            detail = await client.get(f"{nodes}/{node}")
            assert detail.status_code == 200 and detail.json() == listed
            assert not ({"secret_hash", "invitation_id"} & detail.json().keys())
            assert (await client.get(f"{nodes}/{uuid4()}")).status_code == 404
            assert (listed["display_name"], listed["connection_mode"], listed["node_version"]) == (
                "renamed", "discovery", "0.1.0",
            )
            assert (await client.post(f"{nodes}/{node}/revoke")).json() == {"status": "revoked"}
            assert (await client.get(f"{nodes}/{node}")).json()["status"] == "revoked"
            assert (await client.post(f"{nodes}/{node}/approve")).status_code == 409
            rotated = await client.post(f"{invites}/{key}/rotate", json={"lifetime_hours": 1})
            assert rotated.status_code == 200 and rotated.json()["discovery_token"] != token
            assert (await client.post(f"{invites}/{key}/revoke")).status_code == 200
            exposed = (await client.get(invites)).text
            assert "token_hash" not in exposed and token not in exposed

    asyncio.run(run())


@pytest.mark.asyncio
async def test_node_detail_does_not_skip_the_existing_node_read_grant(tmp_path):
    actor = SimpleNamespace(is_owner=False, role=None, is_limited=False)
    async with node_http(tmp_path, actor=actor) as client:
        assert (await client.get(f"/api/node-registry/nodes/{uuid4()}")).status_code == 403
        assert (await client.get("/api/node-registry/nodes")).status_code == 403
