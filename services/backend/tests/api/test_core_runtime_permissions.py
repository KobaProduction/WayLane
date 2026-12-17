"""Core profile editors and Node operators have distinct runtime permissions."""

from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import UUID

import pytest

from app.models.admin import AdminDetails, AdminRoleData
from app.models.admin_role import RolePermissions
from app.routers import core
from app.routers.authentication import get_current
from tests.api import app, client

CORE_ID = 9250
NODE = UUID("5fd0fb1a-511e-4191-a0ed-2576e7911b1a")
PAYLOAD = {"name": "local fixture", "config": {"log": {"loglevel": "warning"}}}
OPERATION_ID = UUID("275cf08a-9bdf-49cc-a440-59bbbcc72716")


@pytest.fixture
def local_core(monkeypatch):
    core_response = {
        **PAYLOAD,
        "id": CORE_ID,
        "type": "xray",
        "created_at": datetime(2026, 1, 1, tzinfo=UTC),
        "exclude_inbound_tags": [],
        "fallbacks_inbound_tags": [],
    }
    save = AsyncMock(return_value=SimpleNamespace(core=core_response, live_on_nodes=True))
    queue = AsyncMock(return_value=1)
    receipt = AsyncMock(return_value={"status": "queued"})
    monkeypatch.setattr(core.core_operator, "modify_core", save)
    monkeypatch.setattr(core, "queue_assigned_editor_cores", queue)
    monkeypatch.setattr(core, "read_receipt", receipt)

    def grants(**permissions):
        actor = AdminDetails(
            id=173, username="local-operator",
            role=AdminRoleData(permissions=RolePermissions.model_validate(permissions)),
        )

        async def current():
            return actor

        monkeypatch.setitem(app.dependency_overrides, get_current, current)

    return SimpleNamespace(save=save, queue=queue, receipt=receipt, grants=grants)


def runtime_request(action):
    base = f"/api/core/{CORE_ID}"
    if action == "save-and-restart":
        return client.put(base, params={"restart_nodes": "true"}, json=PAYLOAD)
    if action in ("apply", "restart"):
        return client.post(f"{base}/{action}")
    target = f"{base}/assignments/{NODE}/apply"
    params = {"expected_generation": 4, "expected_revision": 9}
    if action == "receipt":
        return client.get(f"{target}/receipt", params={**params, "operation_id": str(OPERATION_ID)})
    return client.post(target, params=params)


@pytest.mark.parametrize("action", ["save-and-restart", "apply", "restart", "target", "receipt"])
def test_profile_editor_cannot_dispatch_or_read_runtime_receipt_without_node_grant(local_core, action):
    local_core.grants(cores={"read": True, "update": True}, nodes={"read": True})
    response = runtime_request(action)
    assert response.status_code == 403
    local_core.save.assert_not_awaited()
    local_core.queue.assert_not_awaited()
    local_core.receipt.assert_not_awaited()


def test_save_only_still_works_for_profile_editor(local_core):
    local_core.grants(cores={"update": True})
    response = client.put(f"/api/core/{CORE_ID}", params={"restart_nodes": "false"}, json=PAYLOAD)
    assert response.status_code == 200
    assert response.json()["id"] == CORE_ID
    local_core.save.assert_awaited_once()
    local_core.queue.assert_not_awaited()


@pytest.mark.parametrize(
    ("action", "status", "queue_options"),
    [
        ("apply", 200, {"restart_only": False}),
        ("restart", 204, {"restart_only": True}),
        ("save-and-restart", 200, {"live_update": True}),
    ],
)
def test_authorized_fanout_keeps_existing_result_and_dispatch(local_core, action, status, queue_options):
    local_core.grants(cores={"update": True}, nodes={"update_core": True})
    response = runtime_request(action)
    assert response.status_code == status
    if action == "apply":
        assert response.json() == {"queued_nodes": 1, "status": "queued"}
    if action == "save-and-restart":
        local_core.save.assert_awaited_once()
    else:
        local_core.save.assert_not_awaited()
    assert local_core.queue.await_args.args[1] == CORE_ID
    assert local_core.queue.await_args.kwargs == queue_options


@pytest.mark.parametrize(("action", "read_grant"), [("target", "cores"), ("receipt", "nodes")])
def test_targeted_actions_keep_their_existing_read_grants(local_core, action, read_grant):
    local_core.grants(
        cores={"read": read_grant != "cores"}, nodes={"read": read_grant != "nodes", "update_core": True},
    )
    assert runtime_request(action).status_code == 403
    local_core.queue.assert_not_awaited()
    local_core.receipt.assert_not_awaited()


def test_targeted_operator_does_not_need_profile_edit_grant(local_core):
    local_core.grants(cores={"read": True}, nodes={"read": True, "update_core": True})
    response = runtime_request("target")
    assert response.status_code == 200
    assert response.json() == {"queued_nodes": 1, "status": "queued"}
    assert local_core.queue.await_args.kwargs == {"target": (str(NODE), 4, 9), "receipt_id": None}
    local_core.save.assert_not_awaited()
