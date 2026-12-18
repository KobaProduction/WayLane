"""Role disconnect-policy edits and the node reconciliation they trigger."""

from fastapi import status

from app.routers import admin_role as admin_role_operation
from tests.api import client
from tests.api.helpers import auth_headers, unique_name


def _role_payload(*, blocks: bool) -> dict:
    """The full body the dashboard sends when a role is saved."""
    return {
        "name": unique_name("policy_role"),
        "permissions": {},
        "limits": {
            "max_users": None,
            "data_limit_min": None,
            "data_limit_max": None,
            "expire_min": None,
            "expire_max": None,
            "max_hwid_per_user": None,
        },
        "features": {"can_use_reset_strategy": True, "can_use_next_plan": True},
        "access": {"require_template": False, "allowed_template_ids": None, "allowed_group_ids": None},
        "hwid": {
            "mode": "use_global",
            "enabled": True,
            "forced": False,
            "fallback_limit": None,
            "min_limit": None,
            "max_limit": None,
        },
        "disabled_when_limited": False,
        "disconnect_users_when_limited": blocks,
        "disconnect_users_when_disabled": blocks,
    }


def _create_role(access_token: str, payload: dict) -> int:
    response = client.post("/api/admin-role", headers=auth_headers(access_token), json=payload)
    assert response.status_code == status.HTTP_201_CREATED, response.text
    return response.json()["id"]


def _record_schedules(monkeypatch) -> list[str]:
    calls = []
    monkeypatch.setattr(
        admin_role_operation,
        "wake_committed_role_refreshes",
        lambda: calls.append("scoped retry"),
    )
    return calls


def test_role_save_without_policy_change_does_not_dispatch(access_token, monkeypatch):
    payload = _role_payload(blocks=True)
    role_id = _create_role(access_token, payload)
    calls = _record_schedules(monkeypatch)

    response = client.put(
        f"/api/admin-role/{role_id}",
        headers=auth_headers(access_token),
        json={**payload, "name": unique_name("renamed_role")},
    )

    assert response.status_code == status.HTTP_200_OK, response.text
    assert calls == []


def test_role_policy_change_wakes_the_durable_retry_ledger(access_token, monkeypatch):
    payload = _role_payload(blocks=True)
    role_id = _create_role(access_token, payload)
    calls = _record_schedules(monkeypatch)

    response = client.put(
        f"/api/admin-role/{role_id}",
        headers=auth_headers(access_token),
        json={**payload, "disconnect_users_when_disabled": False},
    )

    assert response.status_code == status.HTTP_200_OK, response.text
    assert response.json()["disconnect_users_when_disabled"] is False
    assert calls == ["scoped retry"]
