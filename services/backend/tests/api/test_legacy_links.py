"""Exact legacy addresses, public UUID changes and Happ handover."""

import asyncio
import base64
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from cryptography.fernet import Fernet

from app.settings import refresh_caches
from tests.api import client
from tests.api.helpers import auth_headers

HAPP = {"User-Agent": "Happ/4.1.3", "X-HWID": "legacy-device"}
OLD = "https://old.example.org/previous/feed/old-token-123456789.abcd"


@pytest.fixture
def links(access_token, active_subscription_factory, monkeypatch, mock_settings):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    settings = mock_settings["subscription"]
    monkeypatch.setitem(settings, "header_placement", "body_start")
    monkeypatch.setitem(settings, "response_headers", {"ProviderID": "qa-provider", "New-URL": "https://wrong.invalid"})
    asyncio.run(refresh_caches())
    item = active_subscription_factory(device_limit=1)
    return "/api/subscriptions/" + item["uuid"], auth_headers(access_token), item


def save(path, headers, item, url=OLD, **extra):
    return client.put(path + "/links", headers=headers, json={
        "generation": 1, "public_uuid": item["uuid"], "legacy_url": url, **extra,
    })


def test_legacy_happ_firewall_and_headers(links, core_sync_headers):
    path, headers, item = links
    result = save(path, headers, item)
    assert result.status_code == 200, result.text
    assert result.json()["legacy_url"] == OLD
    assert result.json()["legacy_last_used_at"] is None
    for url in (OLD.replace("old.", "other."), OLD + "x", OLD.replace("previous", "new")):
        assert client.get(url, headers={"User-Agent": "Clash"}).status_code == 404
    response = client.get(OLD, headers=HAPP)
    assert response.status_code == 200
    assert response.headers.get("new-url") == item["url"], response.headers
    assert response.headers["providerid"] == "qa-provider"
    assert "qa-provider" not in base64.b64decode(response.content).decode()
    assert "wrong.invalid" not in base64.b64decode(response.content).decode()
    assert response.headers["cache-control"] == "no-store"
    assert client.get(path + "/links", headers=headers).json()["legacy_last_used_at"]
    primary = client.get(item["url"], headers=HAPP)
    assert primary.status_code == 200 and "new-url" not in primary.headers
    assert primary.headers["providerid"] == "qa-provider"
    other = client.get(OLD, headers={**HAPP, "User-Agent": "v2rayN"})
    assert other.status_code == 200 and "new-url" not in other.headers
    assert client.get(path + "/devices", headers=headers).json()["count"] == 1
    denied = client.get(OLD, headers={**HAPP, "X-HWID": "another-device"})
    assert denied.status_code == 200 and "new-url" not in denied.headers
    assert b"@192.0.2.1:1#" in base64.b64decode(denied.content)
    assert client.put(path + "/entitlement", headers=core_sync_headers,
                      json={"entitlement": "payment_required", "revision": 2}).status_code == 200
    denied = client.get(OLD, headers=HAPP)
    assert denied.status_code == 200 and "new-url" not in denied.headers
    assert b"@192.0.2.1:1#" in base64.b64decode(denied.content)


def test_change_public_id_and_revoke(links):
    path, headers, item = links
    public = str(uuid4())
    changed = save(path, headers, item, None, public_uuid=public, keep_previous=True)
    assert changed.status_code == 200, changed.text
    doc = changed.json()
    assert doc["legacy_url"] == item["url"] and doc["subscription_uuid"] == item["uuid"]
    assert "/sub/" + public + "." in doc["url"]
    assert client.get(item["url"], headers=HAPP).headers["new-url"] == doc["url"]
    assert client.get(doc["url"] + "/info").json()["subscription_uuid"] == item["uuid"]
    assert save(path, headers, item).status_code == 409
    rotated = client.post(path + "/rotate-access", headers=headers)
    assert rotated.status_code == 200
    for url in (item["url"], doc["url"]):
        assert client.get(url, headers={"User-Agent": "Clash"}).status_code == 404
    assert client.get(path + "/links", headers=headers).json()["legacy_url"] is None


def test_alias_unique_expiry_and_removal(links, active_subscription_factory):
    path, headers, item = links
    other = active_subscription_factory()
    url = OLD.replace("previous/feed", "sub")
    assert save(path, headers, item, url).status_code == 200
    assert client.get(url, headers=HAPP).headers["new-url"] == item["url"]
    second = "/api/subscriptions/" + other["uuid"]
    assert save(second, headers, other, url + "/").status_code == 409
    assert save(second, headers, other, None, public_uuid=item["uuid"]).status_code == 409
    assert save(second, headers, other, item["url"]).status_code == 422
    expired = (datetime.now(UTC) - timedelta(minutes=5)).isoformat()
    assert save(path, headers, item, url, legacy_expires_at=expired).status_code == 200
    assert client.get(url, headers={"User-Agent": "Clash"}).status_code == 404
    assert save(path, headers, item, None).json()["legacy_url"] is None
    assert "new-url" not in client.get(url, headers=HAPP).headers
    assert save(second, headers, other, url).status_code == 200


def test_editor_keeps_provider_and_reserves_new_url(access_token):
    headers = auth_headers(access_token)
    endpoint = "/api/subscription-access"
    document = client.get(endpoint, headers=headers).json()
    draft = document["config"]
    draft["rules"] = [{"pattern": "^Happ", "target": "links_base64", "response_headers": {"ProviderID": "qa-123"}}]
    preview = client.post(endpoint + "/preview", headers=headers, json={
        "draft": draft, "reason": "allowed", "user_agent": "Happ/4.1",
    })
    assert preview.json()["response_headers"]["providerid"] == "qa-123"
    draft["rules"][0]["response_headers"]["NEW-URL"] = "https://wrong.invalid"
    assert client.put(endpoint, headers=headers, json=document).status_code == 422
