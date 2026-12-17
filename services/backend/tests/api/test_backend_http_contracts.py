"""FastAPI schema statements match the supported controls and their existing wire behavior."""

import asyncio
from datetime import UTC, datetime
from types import SimpleNamespace
from uuid import uuid4

import pytest
from sqlalchemy import delete, update

from app.db.models import node_agent_operations, node_agent_registrations
from app.subscription.adapters import access_http as access_implementation
from tests.api import TestSession, app, client
from tests.api.helpers import auth_headers


def component(document, schema):
    return document["components"]["schemas"][schema["$ref"].rsplit("/", 1)[-1]]


def test_registered_openapi_describes_settings_access_conflicts_and_node_operation_outputs():
    document = app.openapi()
    paths = document["paths"]
    settings = paths["/api/settings"]
    write = component(document, settings["put"]["requestBody"]["content"]["application/json"]["schema"])
    assert set(write["properties"]) == {"general", "notification_enable", "webhook"}
    general = component(document, next(
        item for item in write["properties"]["general"]["anyOf"] if "$ref" in item
    ))
    assert set(general["properties"]) == {"default_method", "on_hold_timeout_action"}
    read = component(document, settings["get"]["responses"]["200"]["content"]["application/json"]["schema"])
    assert {"general", "subscription", "hwid"} <= set(read["properties"])
    assert "410" in settings["put"]["responses"]
    access = paths["/api/subscription-access"]
    assert "503" in access["get"]["responses"]
    assert {"409", "503"} <= set(access["put"]["responses"])

    route = paths["/api/node-registry/nodes/{node_uuid}/operation"]
    get_output = route["get"]["responses"]["200"]["content"]["application/json"]["schema"]
    assert len(get_output["anyOf"]) == 2 and {"404", "422"} <= set(route["get"]["responses"])
    post = route["post"]["responses"]
    accepted = component(document, post["202"]["content"]["application/json"]["schema"])
    assert accepted["properties"]["status"]["const"] == "pending"
    assert {"created_at", "reported_at", "updated_at"} <= set(accepted["properties"])
    invalid = component(document, post["422"]["content"]["application/json"]["schema"])
    assert len(invalid["properties"]["detail"]["anyOf"]) == 2
    assert "409" in post


@pytest.mark.parametrize("legacy", [{"hwid": {}}, {"general": {"custom_variables": []}}])
def test_general_settings_keep_existing_gone_for_legacy_owned_fields(access_token, legacy):
    headers = auth_headers(access_token)
    response = client.put("/api/settings", headers=headers, json=legacy)
    assert response.status_code == 410, response.text
    assert response.json() == {"detail": "Use PUT /api/subscription-access for subscription configuration"}


def test_general_settings_keeps_existing_supported_payload_and_read_view(access_token):
    headers = auth_headers(access_token)
    previous = client.get("/api/settings/general", headers=headers).json()
    response = client.put("/api/settings", headers=headers, json={
        "general": {name: previous[name] for name in ("default_method", "on_hold_timeout_action")},
    })
    assert response.status_code == 200, response.text
    assert {"subscription", "general", "hwid"} <= set(response.json())


def test_subscription_access_reports_unavailability_on_the_http_boundary(access_token, monkeypatch):
    headers = auth_headers(access_token)
    saved = client.get("/api/subscription-access", headers=headers)
    assert saved.status_code == 200

    async def unavailable(*_):
        raise access_implementation.SubscriptionAccessUnavailable

    monkeypatch.setattr(access_implementation, "_service", lambda _: SimpleNamespace(read=unavailable, save=unavailable))
    get_result = client.get("/api/subscription-access", headers=headers)
    put_result = client.put("/api/subscription-access", headers=headers, json=saved.json())
    for response in (get_result, put_result):
        assert response.status_code == 503, response.text
        assert response.json() == {"detail": "Subscription settings are not initialized"}


def test_node_operation_idle_pending_and_errors_keep_the_wire_shape(access_token):
    headers = auth_headers(access_token)
    created = client.post("/api/node-registry/classic", headers=headers)
    assert created.status_code == 201
    node = created.json()["node_uuid"]
    endpoint = f"/api/node-registry/nodes/{node}/operation"

    async def changes(*, remove):
        async with TestSession() as session:
            if remove:
                await session.execute(delete(node_agent_operations).where(node_agent_operations.c.node_uuid == node))
                await session.execute(delete(node_agent_registrations).where(node_agent_registrations.c.node_uuid == node))
            else:
                await session.execute(update(node_agent_registrations).where(
                    node_agent_registrations.c.node_uuid == node,
                ).values(status="approved", capabilities=["node.reconnect.v1"], last_seen_at=datetime.now(UTC)))
            await session.commit()

    try:
        assert client.get(f"/api/node-registry/nodes/{uuid4()}/operation", headers=headers).status_code == 404
        idle = client.get(endpoint, headers=headers)
        assert idle.status_code == 200, idle.text
        assert idle.json() == {
            "node_uuid": node, "operation_id": None, "generation": 0, "action": None, "image": None,
            "previous_image": None, "status": "idle", "phase": "idle", "progress": 0, "error_code": None,
        }
        no_image = client.post(endpoint, headers=headers, json={"action": "update", "expected_generation": 0})
        assert no_image.status_code == 422 and isinstance(no_image.json()["detail"], str)
        invalid_body = client.post(endpoint, headers=headers, json={"action": "reconnect", "expected_generation": -1})
        assert invalid_body.status_code == 422 and "expected_generation" in invalid_body.json()["detail"]

        asyncio.run(changes(remove=False))
        requested = client.post(endpoint, headers=headers, json={"action": "reconnect", "expected_generation": 0})
        assert requested.status_code == 202, requested.text
        pending = requested.json()
        assert set(pending) == set(idle.json()) | {"created_at", "updated_at", "reported_at"}
        assert pending["node_uuid"] == node and pending["status"] == "pending"
        assert pending["phase"] == "queued" and pending["reported_at"] is None
        assert datetime.fromisoformat(pending["created_at"]) <= datetime.fromisoformat(pending["updated_at"])
        reread = client.get(endpoint, headers=headers)
        assert reread.status_code == 200, reread.text
        assert reread.json()["operation_id"] == pending["operation_id"]
        assert reread.json()["generation"] == pending["generation"]

        conflict = client.post(endpoint, headers=headers, json={"action": "reconnect", "expected_generation": 0})
        assert conflict.status_code == 409, conflict.text
    finally:
        asyncio.run(changes(remove=True))
