"""Registered passkey removal endpoints against disposable TimescaleDB accounts."""

import asyncio
from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.admin_access.adapters.passkeys import SQLPasskeyRemoval
from app.db.models import AdminPasskey
from app.models.admin import AdminDetails, AdminRoleData
from app.models.admin_role import PermissionScope, RolePermissions
from app.routers.authentication import get_current
from tests.api import TestSession, app, client
from tests.api.helpers import create_admin, delete_admin

BASE = "/api/admin/passkey"


@pytest.fixture
def local_passkeys(access_token, monkeypatch):
    actor = create_admin(access_token)
    peer = create_admin(access_token)

    async def seed():
        async with TestSession() as db:
            credentials = [
                AdminPasskey(
                    admin_id=account["id"], name="Disposable fixture",
                    credential_id=uuid4().bytes, public_key=b"synthetic fixture only",
                )
                for account in (actor, peer)
            ]
            db.add_all(credentials)
            await db.commit()
            return tuple(row.id for row in credentials)

    def grants(*, may_manage_passkeys=False, scope=None):
        value = {"scope": scope} if scope is not None else may_manage_passkeys
        permissions = RolePermissions.model_validate({"admins": {"passkeys": value}})
        principal = AdminDetails(
            id=actor["id"], username=actor["username"], role=AdminRoleData(permissions=permissions),
        )

        async def current():
            return principal

        return current

    try:
        actor_key, peer_key = asyncio.run(seed())
        yield SimpleNamespace(
            actor=actor["id"], peer=peer["id"], actor_key=actor_key, peer_key=peer_key, grants=grants,
        )
    finally:
        with monkeypatch.context() as cleanup:
            if get_current in app.dependency_overrides:
                cleanup.delitem(app.dependency_overrides, get_current)
            delete_admin(access_token, peer["username"])
            delete_admin(access_token, actor["username"])


def key_ids(fixture):
    async def read():
        async with TestSession() as db:
            return set(await db.scalars(select(AdminPasskey.id).where(
                AdminPasskey.admin_id.in_([fixture.actor, fixture.peer]),
            )))

    return asyncio.run(read())


def test_delete_preserves_target_admission_and_existing_status_order(local_passkeys, monkeypatch):
    f = local_passkeys
    monkeypatch.setitem(app.dependency_overrides, get_current, f.grants())
    missing_admin = client.delete(f"{BASE}/admins/{10**9}/{f.peer_key}")
    denied = client.delete(f"{BASE}/admins/{f.peer}/{f.peer_key}")
    assert missing_admin.status_code == denied.status_code == 403
    assert missing_admin.json() == denied.json()
    wrong_owner = client.delete(f"{BASE}/{f.peer_key}")
    assert wrong_owner.status_code == 404
    assert wrong_owner.json() == {"detail": "Passkey not found"}
    assert key_ids(f) == {f.actor_key, f.peer_key}

    own = client.delete(f"{BASE}/admins/{f.actor}/{f.actor_key}")
    assert own.status_code == 200
    assert own.json() == {"ok": True}
    assert key_ids(f) == {f.peer_key}
    assert client.delete(f"{BASE}/{f.actor_key}").status_code == 404


def test_authorized_admin_can_only_delete_credentials_belonging_to_target(local_passkeys, monkeypatch):
    f = local_passkeys
    monkeypatch.setitem(app.dependency_overrides, get_current, f.grants(may_manage_passkeys=True))
    wrong_owner = client.delete(f"{BASE}/admins/{f.peer}/{f.actor_key}")
    assert wrong_owner.status_code == 404
    assert wrong_owner.json() == {"detail": "Passkey not found"}
    assert key_ids(f) == {f.actor_key, f.peer_key}

    removed = client.delete(f"{BASE}/admins/{f.peer}/{f.peer_key}")
    assert removed.status_code == 200
    assert removed.json() == {"ok": True}
    assert key_ids(f) == {f.actor_key}


@pytest.mark.parametrize("method", ["GET", "DELETE"])
def test_explicit_own_passkey_delegation_does_not_extend_to_another_admin(local_passkeys, monkeypatch, method):
    f = local_passkeys
    monkeypatch.setitem(app.dependency_overrides, get_current, f.grants(scope=PermissionScope.OWN))

    def request_target(admin_id):
        suffix = f"/{f.peer_key}" if method == "DELETE" else ""
        return client.request(method, f"{BASE}/admins/{admin_id}{suffix}")

    denied = request_target(f.peer)
    missing = request_target(10**9)
    assert denied.status_code == missing.status_code == 403
    assert denied.json() == missing.json() == {
        "detail": "Permission denied: admins.passkeys (scope: own)",
    }
    assert key_ids(f) == {f.actor_key, f.peer_key}
    assert client.get(f"{BASE}/admins/{f.actor}").json() == [{"id": f.actor_key, "name": "Disposable fixture"}]


def test_global_passkey_delegate_keeps_access_and_authorized_missing_status(local_passkeys, monkeypatch):
    f = local_passkeys
    monkeypatch.setitem(app.dependency_overrides, get_current, f.grants(scope=PermissionScope.ALL))
    existing = client.get(f"{BASE}/admins/{f.peer}")
    assert existing.status_code == 200
    assert existing.json() == [{"id": f.peer_key, "name": "Disposable fixture"}]

    for response in (
        client.get(f"{BASE}/admins/{10**9}"),
        client.delete(f"{BASE}/admins/{10**9}/{f.peer_key}"),
    ):
        assert response.status_code == 404
        assert response.json() == {"detail": "Admin not found"}

    wrong_credential = client.delete(f"{BASE}/admins/{f.peer}/{f.actor_key}")
    assert wrong_credential.status_code == 404
    assert wrong_credential.json() == {"detail": "Passkey not found"}
    assert key_ids(f) == {f.actor_key, f.peer_key}

    assert client.delete(f"{BASE}/admins/{f.peer}/{f.peer_key}").json() == {"ok": True}
    assert key_ids(f) == {f.actor_key}


def test_commit_failure_rolls_back_the_scoped_delete(local_passkeys, monkeypatch):
    f = local_passkeys
    monkeypatch.setitem(app.dependency_overrides, get_current, f.grants())

    async def reject_commit(_):
        raise RuntimeError("synthetic transaction failure")

    monkeypatch.setattr(SQLPasskeyRemoval, "commit", reject_commit)
    fault = TestClient(app, raise_server_exceptions=False).delete(f"{BASE}/{f.actor_key}")
    assert fault.status_code == 500
    assert "synthetic transaction failure" not in fault.text
    assert key_ids(f) == {f.actor_key, f.peer_key}
