"""The legacy revoke route rotates a key without granting issue or activation rights."""

import pytest

from app.admin_access.domain.keys import CUSTOM_INHERIT_DENIED
from app.models.admin import AdminDetails, AdminRoleData
from app.models.admin_role import PermissionScope, RolePermissions
from app.routers.authentication import get_current
from tests.api import app, client
from tests.api.helpers import auth_headers, create_admin, delete_admin, unique_name


@pytest.fixture
def local_key_owner(access_token):
    admin = create_admin(access_token, role_id=2)
    try:
        login = client.post(
            "/api/admin/token", data={
                "username": admin["username"], "password": admin["password"], "grant_type": "password",
            },
        )
        assert login.status_code == 200
        yield admin, auth_headers(login.json()["access_token"])
    finally:
        delete_admin(access_token, admin["username"])


def issue(headers, **options):
    response = client.post("/api/api_key", headers=headers, json={"name": unique_name("rotation"), **options})
    assert response.status_code == 201
    return response.json()


def key_authenticates(secret):
    return client.get("/api/admin", headers={"X-Api-Key": secret}).status_code


@pytest.mark.parametrize("one_grant", ["delete", "create"])
def test_rotation_requires_both_issue_and_delete_grants(local_key_owner, monkeypatch, one_grant):
    admin, headers = local_key_owner
    key = issue(headers)
    path = f"/api/api_key/{key['id']}"
    actor = AdminDetails(
        id=admin["id"], username=admin["username"],
        role=AdminRoleData(permissions=RolePermissions.model_validate({"api_keys": {one_grant: True}})),
    )

    async def current():
        return actor

    with monkeypatch.context() as override:
        override.setitem(app.dependency_overrides, get_current, current)
        denied = client.post(f"{path}/revoke")
        assert denied.status_code == 403
        assert "api_key" not in denied.json()

    unchanged = client.get(path, headers=headers)
    assert unchanged.status_code == 200
    assert unchanged.json()["revoked_at"] is None
    assert unchanged.json()["status"] == "active"
    assert key_authenticates(key["api_key"]) == 200

    if one_grant == "delete":
        with monkeypatch.context() as override:
            override.setitem(app.dependency_overrides, get_current, current)
            assert client.delete(path).status_code == 204
        assert key_authenticates(key["api_key"]) == 401


def test_rotating_a_disabled_key_does_not_activate_it(local_key_owner):
    _, headers = local_key_owner
    key = issue(headers)
    path = f"/api/api_key/{key['id']}"
    assert client.patch(path, headers=headers, json={"status": "disabled"}).status_code == 200
    rotated = client.post(f"{path}/revoke", headers=headers)
    assert rotated.status_code == 200
    body = rotated.json()
    assert body["id"] == key["id"]
    assert body["revoked_at"] is not None
    assert body["status"] == "disabled"
    assert body["api_key"] != key["api_key"]
    for secret in (key["api_key"], body["api_key"]):
        assert key_authenticates(secret) == 401

    detail = client.get(path, headers=headers)
    assert detail.status_code == 200
    assert detail.json()["status"] == "disabled"
    assert "api_key" not in detail.json()


def test_api_key_with_both_grants_cannot_rotate_an_inherited_key_above_its_ceiling(local_key_owner):
    _, headers = local_key_owner
    inherited = issue(headers)
    custom = issue(headers, inherit_permissions=False, permissions={
        "api_keys": {"delete": {"scope": PermissionScope.OWN}, "create": True},
    })
    path = f"/api/api_key/{inherited['id']}"
    denied = client.post(f"{path}/revoke", headers={"X-Api-Key": custom["api_key"]})
    assert denied.status_code == 403
    assert denied.json() == {"detail": CUSTOM_INHERIT_DENIED}
    assert client.get(path, headers=headers).json()["revoked_at"] is None
    assert key_authenticates(inherited["api_key"]) == 200
