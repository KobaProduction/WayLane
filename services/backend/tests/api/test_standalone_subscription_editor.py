"""Actual UUID editor contract via the admin and Core credentials."""

from contextlib import contextmanager
from uuid import uuid4

import pytest

from tests.api import client
from tests.api.helpers import (
    auth_headers,
    create_admin,
    create_core,
    create_group,
    delete_admin,
    delete_core,
    delete_group,
)

ROOT = "/api/subscriptions"


def data(response, expected):
    assert response.status_code == expected, response.text
    return response.json()


@pytest.fixture
def groups(access_token):
    core = create_core(access_token)
    created = [create_group(access_token, name=f"editor-{uuid4().hex}") for _ in range(4)]
    headers = auth_headers(access_token)
    blocked = client.post("/api/groups/bulk/disable", headers=headers, json={"ids": [created[2]["id"]]})
    assert blocked.is_success, blocked.text
    try:
        yield created
    finally:
        for group in created:
            delete_group(access_token, group["id"])
        delete_core(access_token, core["id"])


@contextmanager
def operated_subscription(owner, actor, groups):
    uuid = str(uuid4())
    data(client.post(ROOT, headers=actor, json={"uuid": uuid, "group_ids": groups}), 201)
    try:
        yield f"{ROOT}/{uuid}"
    finally:
        response = client.delete(f"{ROOT}/{uuid}", headers=owner)
        assert response.status_code == 204, response.text


@contextmanager
def delegated(token, access, *, read=1, update=1, choices=True, require_template=False, group_read=False):
    owner = auth_headers(token)
    grants = {"subscriptions": {"read": {"scope": read}, "update": {"scope": update}, "create": True}}
    if choices:
        grants["groups"] = {"read_simple": True}
    if group_read:
        grants.setdefault("groups", {})["read"] = True
    role = data(client.post("/api/admin-role", headers=owner, json={
        "name": f"editor-{uuid4().hex}", "permissions": grants,
        "access": {"allowed_group_ids": access, "require_template": require_template},
    }), 201)
    account = create_admin(token, role_id=role["id"])
    try:
        login = data(client.post("/api/admin/token", data={
            "username": account["username"], "password": account["password"], "grant_type": "password",
        }), 200)
        yield auth_headers(login["access_token"])
    finally:
        delete_admin(token, account["username"])
        client.delete(f"/api/admin-role/{role['id']}", headers=owner)


def edit(path, headers, version, status=200, **changes):
    response = client.patch(path, headers=headers, json={"expected_version": version, **changes})
    return data(response, status)


def test_scoped_group_picker_and_standalone_edit_preserve_hidden_memberships(access_token, groups):
    owner = auth_headers(access_token)
    first, second, disabled, hidden = groups
    allowed = [group["id"] for group in (first, second, disabled)]
    with delegated(access_token, allowed) as actor:
        assert client.get("/api/groups", headers=actor).status_code == 403
        listing = data(client.get(ROOT + "/group-options?limit=1", headers=actor), 200)
        assert listing["total"] == 2 and len(listing["groups"]) == 1
        exact = data(client.get(ROOT + "/group-options", headers=actor, params={"search": first["name"]}), 200)
        assert exact == {"groups": [{"id": first["id"], "name": first["name"]}], "total": 1}
        for group in (hidden, disabled):
            assert client.post(ROOT, headers=actor, json={"group_ids": [group["id"]]}).status_code == 404

        with operated_subscription(owner, actor, [first["id"]]) as path:
            start = data(client.get(path, headers=actor), 200)
            response = edit(path, owner, start["edit_version"], group_ids=[first["id"], hidden["id"]])
            allowed_view = data(client.get(path, headers=actor), 200)
            assert allowed_view["edit_group_options"] == [{"id": first["id"], "name": first["name"]}]
            version = response["edit_version"]
            edit(path, actor, version, status=404, group_ids=[first["id"], disabled["id"]])
            changed = edit(path, actor, version, group_ids=[first["id"], second["id"], hidden["id"]], device_limit=3)
            assert set(changed["group_ids"]) == {first["id"], second["id"], hidden["id"]}
            assert changed["device_limit"] == 3 and changed["entitlement"] == "payment_required"
            assert changed["entitlement_revision"] == changed["policy_revision"] == 0
            edit(path, actor, version, status=409, device_limit=4)
            current = data(client.get(path, headers=actor), 200)
            assert current["device_limit"] == 3 and current["edit_version"] == changed["edit_version"]
            unavailable = client.post("/api/groups/bulk/disable", headers=owner, json={"ids": [first["id"]]})
            assert unavailable.is_success, unavailable.text
            retained = edit(path, actor, current["edit_version"], device_limit=4)
            assert first["id"] in retained["group_ids"]
            assert first["id"] not in {group["id"] for group in retained["edit_group_options"]}
            removed = edit(path, actor, retained["edit_version"], group_ids=[second["id"]])
            assert removed["group_ids"] == [second["id"]]
            edit(path, actor, removed["edit_version"], status=404, group_ids=[second["id"], hidden["id"]])


def test_human_editor_scope_and_core_authority(access_token, core_sync_headers, groups):
    owner = auth_headers(access_token)
    ids = [groups[0]["id"]]
    with operated_subscription(owner, owner, ids) as path:
        version = data(client.get(path, headers=owner), 200)["edit_version"]
        with delegated(access_token, ids, read=1, update=2, choices=False) as read_own:
            assert client.get(ROOT + "/group-options", headers=read_own).status_code == 403
            edit(path, read_own, version, status=404, device_limit=9)
        with delegated(access_token, ids, read=2, update=1) as update_own:
            assert data(client.get(path, headers=update_own), 200)["edit_version"] is None
            edit(path, update_own, version, status=404, device_limit=9)
        with delegated(access_token, ids, read=2, update=2, require_template=True) as restricted:
            edit(path, restricted, version, status=403, device_limit=9)
        edit(path, owner, version, status=422, entitlement="active")
        data(client.put(path + "/entitlement", headers=core_sync_headers, json={"entitlement": "active", "revision": 1}), 200)
        edit(path, owner, version, status=403, device_limit=9)
        after = data(client.get(path, headers=owner), 200)
        assert after["managed"] and after["edit_version"] is None and after["entitlement"] == "active"
        assert after["entitlement_revision"] == 1 and after["device_limit"] is None

def test_group_directory_search_membership_scope_and_locked_changes(access_token, groups):
    owner = auth_headers(access_token)
    first, second, _disabled, private = groups
    visible = [first["id"], second["id"]]
    path = f"/api/group/{first['id']}/subscriptions"
    with delegated(access_token, visible, group_read=True) as actor:
        listing = data(client.get("/api/groups", params={"limit": 1, "search": first["name"].upper()}, headers=actor), 200)
        assert [row["id"] for row in listing["groups"]] == [first["id"]] and listing["total"] == 1
        assert data(client.get("/api/groups", params={"search": "%"}, headers=actor), 200)["total"] == 0
        assert client.get(f"/api/group/{private['id']}/subscriptions", headers=actor).status_code == 404
        with operated_subscription(owner, owner, visible) as foreign, operated_subscription(owner, actor, [second["id"]]) as own:
            uuid = own.rsplit("/", 1)[1]
            assert data(client.get(path, params={"search": foreign.rsplit("/", 1)[1]}, headers=actor), 200)["uuids"] == []
            before = data(client.get(path, params={"search": uuid[:10], "assigned": False}, headers=actor), 200)
            assert before == {"uuids": [uuid], "total": 1}
            current = data(client.get(own, headers=actor), 200)
            changed = edit(own, actor, current["edit_version"], group_ids=visible)
            assert set(changed["group_ids"]) == set(visible)
            assert data(client.get(path, params={"search": uuid}, headers=actor), 200) == {"uuids": [uuid], "total": 1}
            assert data(client.get(path, params={"search": uuid, "offset": 1}, headers=actor), 200) == {"uuids": [], "total": 1}
            edit(own, actor, current["edit_version"], status=409, group_ids=[second["id"]])
            detached = edit(own, actor, changed["edit_version"], group_ids=[second["id"]])
            assert detached["group_ids"] == [second["id"]]
            assert data(client.get(path, params={"search": uuid}, headers=actor), 200)["uuids"] == []
    with delegated(access_token, visible) as picker_only:
        assert client.get(path, headers=picker_only).status_code == 403
