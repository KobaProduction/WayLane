"""Existing signed sessions remain bound to mutable database credentials."""
from tests.api import client
from tests.api.helpers import auth_headers, create_admin, delete_admin, strong_password, unique_name


def test_replacing_admin_password_invalidates_existing_signed_session(access_token):
    username = unique_name("session_binding")
    password = strong_password("TestInitial")
    account = create_admin(access_token, username=username, password=password, role_id=3)
    try:
        login = client.post(
            "/api/admin/token", data={"username": username, "password": password, "grant_type": "password"}
        )
        assert login.status_code == 200
        cached_headers = auth_headers(login.json()["access_token"])
        current = client.get("/api/admin", headers=cached_headers)
        assert current.status_code == 200
        assert current.json()["id"] == account["id"]

        changed = client.put(
            f"/api/admin/by-id/{account['id']}",
            headers=auth_headers(access_token),
            json={"password": strong_password("TestReplacement")},
        )
        assert changed.status_code == 200
        rejected = client.get("/api/admin", headers=cached_headers)
        assert rejected.status_code == 401
        assert rejected.headers["WWW-Authenticate"] == "Bearer"
        assert rejected.json()["detail"] == "Could not validate credentials"
    finally:
        delete_admin(access_token, username)
