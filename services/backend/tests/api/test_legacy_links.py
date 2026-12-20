"""Exact legacy addresses, public UUID changes and Happ handover."""

import asyncio
import base64
import json
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from cryptography.fernet import Fernet
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from app.settings import refresh_caches
from app.subscription.adapters import legacy
from app.subscription.domain.legacy_feed import legacy_url_digest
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
    revision = client.get(path + "/links", headers=headers).json()["link_revision"]
    return client.put(path + "/links", headers=headers, json={
        "link_revision": revision,
        "generation": 1, "public_uuid": item["uuid"], "legacy_url": url, **extra,
    })


@pytest.fixture
def trusted_export(links, tmp_path, monkeypatch):
    item = links[2]
    path = tmp_path / "issued.json"
    private = Ed25519PrivateKey.generate()
    payload = json.dumps({item["uuid"]: {
        "generation": 1, "url_sha256": legacy_url_digest(OLD),
        "valid_until": (datetime.now(UTC) + timedelta(days=10)).isoformat(),
    }}).encode()
    path.write_bytes(payload)
    (tmp_path / "issued.json.sig").write_bytes(private.sign(payload))
    monkeypatch.setenv("WAYLANE_PASARGUARD_MIGRATIONS_FILE", str(path))
    key = base64.b64encode(private.public_key().public_bytes_raw()).decode()
    monkeypatch.setenv("WAYLANE_PASARGUARD_MIGRATION_PUBLIC_KEY", key)
    return path


def test_legacy_happ_firewall_and_headers(links, core_sync_headers, trusted_export):
    path, headers, item = links
    result = save(path, headers, item)
    assert result.status_code == 200, result.text
    assert result.json()["legacy_url"] == OLD and result.json()["legacy_active"]
    assert result.json()["legacy_last_used_at"] is None
    for url in (OLD.replace("old.", "other."), OLD + "x", OLD.replace("previous", "new")):
        assert client.get(url, headers={"User-Agent": "Clash"}).status_code == 404
    response = client.get(OLD, headers=HAPP)
    assert response.status_code == 200
    assert response.headers.get("new-url") == item["url"], response.headers
    assert "replace the link manually" in base64.b64decode(response.headers["sub-info-text"][7:]).decode()
    assert response.headers["providerid"] == "qa-provider"
    assert "qa-provider" not in base64.b64decode(response.content).decode()
    assert "wrong.invalid" not in base64.b64decode(response.content).decode()
    assert response.headers["cache-control"] == "no-store"
    assert client.get(path + "/links", headers=headers).json()["legacy_last_used_at"]
    primary = client.get(item["url"], headers=HAPP)
    assert primary.status_code == 200 and "new-url" not in primary.headers
    assert primary.headers["sub-info-text"] == "0"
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
    assert save(path, headers, item).status_code == 422
    assert save(path, headers, item, None, public_uuid=str(uuid4())).status_code == 409
    changed = save(path, headers, item, None, keep_previous=True)
    assert changed.status_code == 200, changed.text
    doc = changed.json()
    assert doc["legacy_url"] == item["url"] and doc["subscription_uuid"] == item["uuid"]
    assert item["uuid"] != doc["public_uuid"]
    assert "/sub/" + doc["public_uuid"] + "." in doc["url"]
    remaining = datetime.fromisoformat(doc["legacy_expires_at"]) - datetime.now(UTC)
    assert timedelta(days=6, hours=23) < remaining <= timedelta(days=7)
    old = client.get(item["url"], headers={**HAPP, "Accept-Language": "ru"})
    warning = base64.b64decode(old.headers["sub-info-text"][7:]).decode()
    assert "замените ссылку вручную" in warning
    body = base64.b64decode(old.content).decode()
    assert "#announce: base64:" in body and "@192.0.2.1:1#" not in body
    assert warning in base64.b64decode(body.split("#announce: base64:")[1].splitlines()[0]).decode()
    preview = client.post("/api/subscription-access/preview", headers=headers, json={
        "reason": "legacy_link", "user_agent": HAPP["User-Agent"], "accept_language": "ru",
    }).json()
    assert preview["decision"] == "normal_subscription" and preview["preview_text"] == warning
    assert preview["response_headers"]["sub-info-text"] == old.headers["sub-info-text"]
    assert "#announce: base64:" in preview["body"]
    assert "announce" not in preview["response_headers"]
    assert client.get(item["url"], headers=HAPP).headers["new-url"] == doc["url"]
    assert doc["legacy_active"]
    assert client.get(doc["url"] + "/info").json()["subscription_uuid"] == item["uuid"]
    assert save(path, headers, item).status_code == 409
    rotated = client.post(path + "/reissue", headers=headers)
    assert rotated.status_code == 200
    assert doc["public_uuid"] not in rotated.json()["url"]
    for url in (item["url"], doc["url"]):
        assert client.get(url, headers={"User-Agent": "Clash"}).status_code == 404
    assert client.get(path + "/links", headers=headers).json()["legacy_url"] is None


def test_alias_unique_expiry_and_removal(links, active_subscription_factory, trusted_export, monkeypatch):
    path, headers, item = links
    other = active_subscription_factory()
    second = "/api/subscriptions/" + other["uuid"]
    assert save(second, headers, other, OLD).status_code == 422
    assert save(second, headers, other, item["url"]).status_code == 422
    assert save(path, headers, item, OLD + "x").status_code == 422
    for days in (-1, 11):
        until = (datetime.now(UTC) + timedelta(days=days)).isoformat()
        assert save(path, headers, item, legacy_expires_at=until).status_code == 422
    assert save(path, headers, item).status_code == 200
    signed = trusted_export.read_bytes()
    trusted_export.write_bytes(signed + b" ")
    assert client.get(path + "/links", headers=headers).json()["legacy_active"] is False
    assert client.get(OLD, headers={"User-Agent": "Clash"}).status_code == 404
    trusted_export.write_bytes(signed)
    assert client.get(OLD, headers=HAPP).headers["new-url"] == item["url"]
    monkeypatch.setenv("WAYLANE_PASARGUARD_MIGRATION_PUBLIC_KEY", "bad")
    assert client.get(OLD, headers={"User-Agent": "Clash"}).status_code == 404
    assert save(path, headers, item, None).json()["legacy_url"] is None
    assert "new-url" not in client.get(OLD, headers=HAPP).headers


def test_operator_can_reattach_only_a_signed_previous_link(links, active_subscription_factory):
    path, headers, item = links
    current = save(path, headers, item, None, keep_previous=True).json()
    version = {"generation": current["generation"], "public_uuid": current["public_uuid"]}
    expiry = (datetime.now(UTC) + timedelta(days=2)).isoformat()
    assert save(path, headers, item, item["url"], legacy_expires_at=expiry, **version).status_code == 200
    assert save(path, headers, item, None, **version).status_code == 200
    assert "new-url" not in client.get(item["url"], headers=HAPP).headers
    other = active_subscription_factory()
    for url in (other["url"], current["url"], item["url"] + "x", item["url"].replace("/sub/", "/wrong/")):
        assert save(path, headers, item, url, **version).status_code == 422
    restored = save(path, headers, item, item["url"], **version)
    assert restored.status_code == 200 and restored.json()["url"] == current["url"]
    assert client.get(item["url"], headers=HAPP).headers["new-url"] == current["url"]


def test_replace_with_earlier_signed_link_preserves_primary_and_reissue_revokes_history(links):
    path, headers, item = links
    middle = save(path, headers, item, None, keep_previous=True).json()
    version = {"generation": middle["generation"], "public_uuid": middle["public_uuid"]}
    assert save(path, headers, item, None, **version).status_code == 200
    current = save(path, headers, item, None, keep_previous=True, **version).json()
    version = {"generation": current["generation"], "public_uuid": current["public_uuid"]}
    assert current["legacy_url"] == middle["url"]
    assert save(path, headers, item, OLD, **version).status_code == 422
    assert client.get(middle["url"], headers=HAPP).headers["new-url"] == current["url"]
    replacement = save(path, headers, item, item["url"], **version).json()
    assert replacement["url"] == current["url"] and replacement["legacy_last_used_at"] is None
    assert "new-url" not in client.get(middle["url"], headers=HAPP).headers
    assert client.get(item["url"], headers=HAPP).headers["new-url"] == current["url"]
    assert client.post(path + "/reissue", headers=headers).status_code == 200
    reissued = client.get(path + "/links", headers=headers).json()
    for url in (item["url"], middle["url"], current["url"]):
        result = save(path, headers, item, url, generation=reissued["generation"], public_uuid=reissued["public_uuid"])
        assert result.status_code == 422


def test_expired_alias_does_not_redirect_or_admit(links, monkeypatch):
    path, headers, item = links
    current = save(path, headers, item, None, keep_previous=True).json()
    deadline = datetime.fromisoformat(current["legacy_expires_at"])

    class AtExpiry(datetime):
        @classmethod
        def now(cls, tz=None):
            return deadline.astimezone(tz)

    monkeypatch.setattr(legacy, "datetime", AtExpiry)
    response = client.get(item["url"], headers=HAPP)
    assert "new-url" not in response.headers
    assert b"@192.0.2.1:1#" in base64.b64decode(response.content)
    assert client.get(path + "/devices", headers=headers).json()["count"] == 0
    assert client.get(path + "/links", headers=headers).json()["legacy_active"] is False
    assert client.get(current["url"], headers=HAPP).headers["sub-info-text"] == "0"


def test_missing_origin_cannot_revoke_access(links, mock_settings, monkeypatch):
    path, headers, item = links
    monkeypatch.setitem(mock_settings["subscription"], "url_prefix", "")
    asyncio.run(refresh_caches())
    assert client.post(path + "/reissue", headers=headers).status_code == 503
    batch = client.post("/api/subscriptions/bulk/reissue", headers=headers, json={"uuids": [item["uuid"]]})
    assert batch.status_code == 503
    assert client.get(item["url"] + "/info").status_code == 200


def test_migration_event_respects_custom_text_and_denials(links, mock_settings, monkeypatch):
    path, headers, item = links
    policy = {"legacy_link": {"ru": "Замените старую ссылку"}}
    monkeypatch.setitem(mock_settings["subscription"], "response_policy", policy)
    monkeypatch.setitem(mock_settings["subscription"], "announce", "Service notice")
    asyncio.run(refresh_caches())
    current = save(path, headers, item, None, keep_previous=True).json()
    response = client.get(item["url"], headers={**HAPP, "Accept-Language": "ru"})
    assert base64.b64decode(response.headers["sub-info-text"][7:]).decode() == policy["legacy_link"]["ru"]
    body = base64.b64decode(response.content).decode()
    combined = base64.b64decode(body.split("#announce: base64:")[1].splitlines()[0]).decode()
    assert combined == "Замените старую ссылку\nService notice"
    preview = client.post("/api/subscription-access/preview", headers=headers, json={
        "reason": "legacy_link", "user_agent": HAPP["User-Agent"], "webhook": "deny",
    }).json()
    assert preview["decision"] == "notice_200" and preview["reason"] == "commercial_denied"
    invalid = client.get(current["url"] + "x", headers={**HAPP, "Accept-Language": "ru"})
    assert "new-url" not in invalid.headers
    assert "Активируйте новую ссылку" in base64.b64decode(invalid.headers["sub-info-text"][7:]).decode()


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


def test_stale_expiry_change_cannot_restore_an_unlinked_alias(links, trusted_export):
    path, headers, item = links
    bound = save(path, headers, item).json()
    removed = save(path, headers, item, None).json()
    assert removed["generation"] == bound["generation"]
    assert removed["public_uuid"] == bound["public_uuid"]
    assert removed["link_revision"] > bound["link_revision"]
    stale = save(path, headers, item, link_revision=bound["link_revision"])
    assert stale.status_code == 409
    assert client.get(path + "/links", headers=headers).json()["legacy_url"] is None
