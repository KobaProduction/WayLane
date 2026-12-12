"""HTTP contract checks: one authoritative config endpoint, no old routes."""

from tests.api import client
from tests.api.helpers import auth_headers

ACCESS = "/api/subscription-access"


def test_access_requires_auth_and_retires_old_editor_paths(access_token):
    assert client.get(ACCESS).status_code in (401, 403)
    headers = auth_headers(access_token)
    for endpoint in (
        "/api/subscription-firewall",
        "/api/subscription-response-policies",
        "/api/subscription-firewall/device-events",
    ):
        assert client.get(endpoint, headers=headers).status_code == 404

    response = client.get(ACCESS, headers=headers)
    assert response.status_code == 200, response.text
    snapshot = response.json()
    assert set(snapshot) == {"etag", "config"}
    assert {"rules", "response_policy", "device_events"} <= set(snapshot["config"])


def test_one_document_noop_and_stale_etag_are_explicit(access_token):
    headers = auth_headers(access_token)
    original = client.get(ACCESS, headers=headers).json()
    unchanged = client.put(ACCESS, headers=headers, json=original)
    assert unchanged.status_code == 200, unchanged.text
    assert unchanged.json()["etag"] == original["etag"]

    stale = {"etag": "sha256:" + "0" * 64, "config": original["config"]}
    conflict = client.put(ACCESS, headers=headers, json=stale)
    assert conflict.status_code == 409, conflict.text
    assert client.get(ACCESS, headers=headers).json()["etag"] == original["etag"]

    old_write = client.put("/api/settings", headers=headers, json={
        "subscription": original["config"],
    })
    assert old_write.status_code == 410, old_write.text
    assert client.get(ACCESS, headers=headers).json()["etag"] == original["etag"]


def test_preview_is_not_a_commercial_grant(access_token):
    headers = auth_headers(access_token)
    policy = {
        "rules": [{
            "id": "test-notice", "name": "Inert notice", "ua_match": "contains",
            "ua_value": "Happ", "reason": "device_limit", "mode": "notice_200",
        }],
        "notices": {
            "device_limit": {"en": {
                "title": "Device limit", "lines": ["Remove an old device"],
            }},
        },
    }
    preview = client.post(ACCESS + "/preview", headers=headers, json={
        "config": policy, "user_agent": "Happ/2.0", "client_format": "links_base64",
        "accept_language": "en", "reason": "device_limit",
    })
    assert preview.status_code == 200, preview.text
    result = preview.json()
    assert result["decision"] == "notice_200" and result["status"] == 200
    assert result["wire_format"] == "links_base64"

    incompatible = client.post(ACCESS + "/preview", headers=headers, json={
        "config": policy, "user_agent": "Happ/2.0", "client_format": "clash",
        "accept_language": "en", "reason": "device_limit",
    })
    assert incompatible.status_code == 200
    assert incompatible.json()["decision"] == "http_error"

    assert client.get("/sub/not-a-valid-token", headers={
        "User-Agent": "Happ/2.0", "Accept": "*/*",
    }).status_code == 404
    assert client.get("/sub/not-a-valid-token", headers={
        "User-Agent": "Mozilla/5.0", "Accept": "text/html",
    }).status_code == 404
