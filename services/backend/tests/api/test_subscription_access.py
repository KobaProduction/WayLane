"""HTTP contract checks: one authoritative config endpoint, no old routes."""

import asyncio
import base64
import json
from datetime import UTC, datetime, timedelta
from urllib.parse import unquote, urlsplit
from uuid import uuid4

import yaml
from sqlalchemy import func, select

from app.db.models import Subscription, SubscriptionHWID
from app.settings import refresh_caches
from app.subscription.adapters.identity import subscription_token
from config import subscription_env_settings
from tests.api import TestSession, client
from tests.api.helpers import (
    auth_headers,
    create_core,
    create_group,
    delete_group,
    get_inbounds,
)

ACCESS = "/api/subscription-access"


def test_dev_standalone_valid_link_renders_native_formats_and_checks_hwid(monkeypatch, access_token, mock_settings):
    """Real public handlers and format renderers, without forging Core entitlement.

    This exercises the built-in development-only unpaid gate with synthetic
    Core, host, group and UUID. No billing state is modified.
    """
    original_prefix = mock_settings["subscription"]["url_prefix"]
    original_forced = mock_settings["hwid"]["forced"]
    original_policy = mock_settings["subscription"].get("response_policy")
    original_display = mock_settings["subscription"].get("browser_display")
    original_announce = mock_settings["subscription"].get("announce", "")
    original_announce_url = mock_settings["subscription"].get("announce_url", "")
    original_support_url = mock_settings["subscription"].get("support_url", "")
    original_allow_browser_config = mock_settings["subscription"].get("allow_browser_config", True)
    original_applications = mock_settings["subscription"]["applications"]
    original_rules = mock_settings["subscription"]["rules"]
    monkeypatch.setattr(subscription_env_settings, "dev_allow_unpaid", True)
    monkeypatch.setenv("DEPLOYMENT_ENVIRONMENT", "development")
    monkeypatch.setitem(mock_settings["subscription"], "url_prefix", "http://localhost")
    asyncio.run(refresh_caches())
    headers = auth_headers(access_token)
    created_core = None
    created_group = None
    created_host = None
    created_sub = None

    try:
        created_core = create_core(access_token)
        tags = get_inbounds(access_token)
        # XHTTP is valid for link clients, but classic Clash intentionally
        # excludes it. Select a transport supported by all tested formats.
        assert "Shadowsocks TCP" in tags, "Synthetic Core must provide a shared Shadowsocks inbound"
        tag = "Shadowsocks TCP"
        created_group = create_group(access_token, inbound_tags=[tag])
        host = client.post(
            "/api/host/",
            headers=headers,
            json={
                "remark": f"qa_{uuid4().hex[:8]}",
                "address": ["127.0.0.1"],
                "port": 443,
                "inbound_tag": tag,
                "priority": 1,
                "sni": ["example.invalid"],
            },
        )
        assert host.status_code == 201, host.text[:250]
        created_host = host.json()["id"]

        created_sub = uuid4()
        created = client.post(
            "/api/subscriptions",
            headers=headers,
            json={
                "uuid": str(created_sub),
                "group_ids": [created_group["id"]],
                "device_limit": 1,
            },
        )
        assert created.status_code == 201, created.text[:250]

        async def token_for_test_uuid():
            async with TestSession() as session:
                obj = (await session.execute(select(Subscription).where(Subscription.uuid == created_sub))).scalar_one()
                assert obj.entitlement == "payment_required"
                assert obj.entitlement_revision == 0 and obj.policy_revision == 0
                return await subscription_token(obj)

        token = asyncio.run(token_for_test_uuid())
        issued = client.get(f"/api/subscriptions/{created_sub}/link", headers=headers)
        assert issued.status_code == 200
        address = urlsplit(issued.json()["url"])
        assert address.scheme == "http" and address.hostname == "localhost"
        path = f"/{subscription_env_settings.path}/{token}"
        assert address.path == path
        first_headers = {"User-Agent": "Happ/2.0", "X-HWID": "qa-device-A"}

        base64_response = client.get(path, headers=first_headers)
        assert base64_response.headers["sub-info-text"] == "0"
        assert base64_response.status_code == 200, base64_response.text[:180]
        decoded = base64.b64decode(base64_response.content, validate=True).decode()
        assert "ss://" in decoded and "@127.0.0.1:" in decoded
        assert "192.0.2.1:1#" not in decoded

        for suffix in ("links", "links_base64", "xray", "sing_box", "clash", "clash_meta", "wireguard", "outline"):
            old_url = f"{path}/{suffix}"
            assert client.get(old_url, headers={"User-Agent": "Clash"}).status_code == 404
            notice = client.get(old_url, headers=first_headers)
            assert notice.status_code == 200
            inert = base64.b64decode(notice.content, validate=True)
            assert b"@192.0.2.1:1#" in inert and b"@127.0.0.1:" not in inert

        plain = client.get(path, headers={**first_headers, "User-Agent": "TestClient/links"})
        assert plain.status_code == 200 and "ss://" in plain.text

        # A valid token with no known client renderer can receive an
        # explicitly configured inert installation recommendation. A missing
        # token must still be a 404, never an identity oracle.
        monkeypatch.setitem(
            mock_settings["subscription"],
            "rules",
            [
                {"pattern": "^Happ", "target": "links_base64"},
            ],
        )
        asyncio.run(refresh_caches())
        mystery_headers = {"User-Agent": "UnknownVPNApp/1.0", "Accept": "*/*"}
        unknown_default = client.get(path, headers=mystery_headers)
        assert unknown_default.status_code == 406
        unsupported_policy = {
            "rules": [
                {
                    "id": "install-app",
                    "name": "Supported apps",
                    "reason": "unsupported_client",
                    "mode": "notice_200",
                }
            ],
            "notices": {
                "unsupported_client": {
                    "en": {
                        "title": "Unsupported VPN application",
                        "lines": ["Install Happ or V2RayTun"],
                    },
                },
            },
        }
        monkeypatch.setitem(mock_settings["subscription"], "response_policy", unsupported_policy)
        asyncio.run(refresh_caches())
        unknown_notice = client.get(path, headers=mystery_headers)
        assert unknown_notice.status_code == 200
        decoded_notice = base64.b64decode(unknown_notice.content, validate=True).decode()
        assert "Install%20Happ%20or%20V2RayTun" in decoded_notice
        assert "@192.0.2.1:1#" in decoded_notice and "@127.0.0.1:" not in decoded_notice
        no_identity = client.get("/sub/not-a-valid-token", headers=mystery_headers)
        assert no_identity.status_code == 404

        preview = client.post(
            ACCESS + "/preview",
            headers=headers,
            json={
                "config": unsupported_policy,
                "user_agent": "UnknownVPNApp/1.0",
                "reason": "unsupported_client",
                "accept_language": "en",
            },
        )
        assert preview.status_code == 200
        assert preview.json()["decision"] == "notice_200"
        assert preview.json()["status"] == 200
        assert preview.json()["wire_format"] == "links_base64"
        monkeypatch.setitem(mock_settings["subscription"], "rules", original_rules)
        if original_policy is None:
            mock_settings["subscription"].pop("response_policy", None)
        else:
            monkeypatch.setitem(mock_settings["subscription"], "response_policy", original_policy)
        asyncio.run(refresh_caches())

        clash = client.get(
            path,
            headers={
                "User-Agent": "Clash/2.0",
                "X-HWID": "qa-device-A",
            },
        )
        assert clash.status_code == 200 and "proxies" in clash.text
        parsed_clash = yaml.safe_load(clash.text)
        assert parsed_clash["proxies"] and parsed_clash["proxies"][0]["server"] == "127.0.0.1"

        singbox = client.get(
            path,
            headers={
                "User-Agent": "SFA/1.0",
                "X-HWID": "qa-device-A",
            },
        )
        assert singbox.status_code == 200
        singbox_config = json.loads(singbox.text)
        assert any(out.get("server") == "127.0.0.1" for out in singbox_config.get("outbounds", []))

        for client_agent in ("v2rayTun/1.0", "ClientHub/1.0"):
            link_response = client.get(
                path,
                headers={
                    "User-Agent": client_agent,
                    "X-HWID": "qa-device-A",
                },
            )
            assert link_response.status_code == 200
            body = base64.b64decode(link_response.content, validate=True).decode()
            assert "ss://" in body and "@127.0.0.1:" in body

        mihomo = client.get(
            path,
            headers={
                "User-Agent": "FlClashX/2.0",
                "X-HWID": "qa-device-A",
            },
        )
        assert mihomo.status_code == 200
        mihomo_config = yaml.safe_load(mihomo.text)
        assert any(proxy.get("server") == "127.0.0.1" for proxy in mihomo_config.get("proxies", []))

        browser = client.get(
            path,
            headers={
                "User-Agent": "Mozilla/5.0",
                "Accept": "text/html",
            },
        )
        assert browser.status_code == 200 and "text/html" in browser.headers["content-type"]
        assert browser.headers.get("cache-control") == "no-store"

        # Browser presentation controls must actually affect public HTML,
        # independently of the client's ability to download native formats.
        monkeypatch.setitem(
            mock_settings["subscription"],
            "browser_display",
            {
                "subscription_id": False,
                "status": False,
                "traffic_limit": False,
                "traffic_used": False,
                "expiry": False,
                "announcement": False,
                "applications": False,
                "config_links": False,
                "profile_title": False,
                "support_link": False,
            },
        )
        asyncio.run(refresh_caches())
        minimal_browser = client.get(
            path,
            headers={"User-Agent": "Mozilla/5.0", "Accept": "text/html"},
        )
        assert minimal_browser.status_code == 200
        assert str(created_sub) not in minimal_browser.text
        assert "Subscription Links" not in minimal_browser.text
        assert "Data Limit:" not in minimal_browser.text
        assert "Data Used:" not in minimal_browser.text
        assert "Recommended Applications" not in minimal_browser.text
        assert "ss://" not in minimal_browser.text
        mock_settings["subscription"].pop("browser_display", None)
        asyncio.run(refresh_caches())

        full = client.get(path, headers=first_headers)
        assert full.status_code == 200
        assert "ss://" in base64.b64decode(full.content, validate=True).decode()

        for suffix in ("clash", "sing_box", "xray"):
            rendered = client.get(path, headers={**first_headers, "User-Agent": f"TestClient/{suffix}"})
            assert rendered.status_code == 200
            body = yaml.safe_load(rendered.text) if suffix == "clash" else json.loads(rendered.text)
            if suffix == "clash":
                assert isinstance(body, dict) and body.get("proxies")
            elif suffix == "sing_box":
                assert isinstance(body, dict) and body.get("outbounds")
            else:
                # Xray's native multi-outbound JSON is an array, unlike
                # sing-box's document with an `outbounds` property.
                assert isinstance(body, list) and body and isinstance(body[0], dict)

        denied = client.get(
            path,
            headers={
                "User-Agent": "Happ/2.0",
                "X-HWID": "qa-device-B",
            },
        )
        assert denied.status_code == 200
        assert "Device%20limit" in base64.b64decode(denied.content).decode()

        # A positive cap must be strict even if global `forced` is false;
        # otherwise clients can omit X-HWID to evade device counting.
        missing_without_forced = client.get(path, headers={"User-Agent": "Happ/2.0"})
        assert missing_without_forced.status_code == 200
        assert "HWID" in base64.b64decode(missing_without_forced.content).decode()
        anonymous_browser = client.get(
            path,
            headers={
                "User-Agent": "Mozilla/5.0",
                "Accept": "text/html",
            },
        )
        assert anonymous_browser.status_code == 200
        assert "Subscription Links" not in anonymous_browser.text
        admitted_browser = client.get(
            path,
            headers={
                "User-Agent": "Mozilla/5.0",
                "Accept": "text/html",
                "X-HWID": "qa-device-A",
            },
        )
        assert admitted_browser.status_code == 200
        assert "Subscription Links" in admitted_browser.text

        # The auxiliary app-list endpoint must not leak alternate import URLs
        # around the same browser/HWID copy gate used by the HTML page.
        monkeypatch.setitem(
            mock_settings["subscription"],
            "applications",
            [
                {
                    "name": "Test client",
                    "import_url": "test-client://import/{url}",
                    "platform": "ios",
                    "show_when_hwid_enabled": True,
                    "download_links": [
                        {
                            "name": "Download",
                            "url": "https://example.invalid/app",
                            "language": "en",
                        }
                    ],
                }
            ],
        )
        asyncio.run(refresh_caches())
        apps_without_hwid = client.get(path + "/apps", headers={"User-Agent": "Mozilla/5.0"})
        assert apps_without_hwid.status_code == 200
        assert apps_without_hwid.json()
        assert all(not app["import_url"] for app in apps_without_hwid.json())
        apps_with_hwid = client.get(
            path + "/apps",
            headers={
                "User-Agent": "Mozilla/5.0",
                "X-HWID": "qa-device-A",
            },
        )
        assert apps_with_hwid.status_code == 200
        assert any(app["import_url"] for app in apps_with_hwid.json())

        monkeypatch.setitem(mock_settings["subscription"], "allow_browser_config", False)
        asyncio.run(refresh_caches())
        apps_copy_disabled = client.get(
            path + "/apps",
            headers={
                "User-Agent": "Mozilla/5.0",
                "X-HWID": "qa-device-A",
            },
        )
        assert apps_copy_disabled.status_code == 200
        assert all(not app["import_url"] for app in apps_copy_disabled.json())
        monkeypatch.setitem(mock_settings["subscription"], "allow_browser_config", True)
        monkeypatch.setitem(
            mock_settings["subscription"],
            "browser_display",
            {
                "applications": False,
            },
        )
        asyncio.run(refresh_caches())
        apps_hidden = client.get(
            path + "/apps",
            headers={
                "User-Agent": "Mozilla/5.0",
                "X-HWID": "qa-device-A",
            },
        )
        assert apps_hidden.status_code == 200 and apps_hidden.json() == []
        monkeypatch.setitem(mock_settings["subscription"], "browser_display", original_display)
        asyncio.run(refresh_caches())

        monkeypatch.setitem(mock_settings["subscription"], "announce", "Account information")
        monkeypatch.setitem(mock_settings["subscription"], "announce_url", "https://t.me/example")
        monkeypatch.setitem(mock_settings["subscription"], "support_url", "https://support.example.invalid/help")
        monkeypatch.setitem(
            mock_settings["subscription"],
            "browser_display",
            {
                "announcement": True,
                "announcement_link": False,
                "support_link": True,
            },
        )
        asyncio.run(refresh_caches())
        announcement_only = client.get(
            path,
            headers={
                "User-Agent": "Mozilla/5.0",
                "Accept": "text/html",
                "X-HWID": "qa-device-A",
            },
        )
        assert announcement_only.status_code == 200
        assert "Account information" in announcement_only.text
        assert "More info" not in announcement_only.text
        assert "https://t.me/example" not in announcement_only.text
        assert "https://support.example.invalid/help" in announcement_only.text

        monkeypatch.setitem(
            mock_settings["subscription"],
            "response_policy",
            {
                "rules": [
                    {
                        "id": "happ-limit",
                        "name": "Inform Happ on limit",
                        "ua_match": "contains",
                        "ua_value": "Happ",
                        "reason": "device_limit",
                        "mode": "notice_200",
                    }
                ],
                "notices": {
                    "device_limit": {
                        "en": {
                            "title": "Device limit",
                            "lines": ["Remove an old device"],
                        }
                    }
                },
            },
        )
        asyncio.run(refresh_caches())
        notice = client.get(
            path,
            headers={
                "User-Agent": "Happ/2.0",
                "X-HWID": "qa-device-B",
                "Accept-Language": "en-US,en;q=0.8",
            },
        )
        assert notice.status_code == 200
        assert notice.headers["cache-control"] == "no-store"
        assert notice.headers["announce"].startswith("base64:")
        inert = base64.b64decode(notice.content, validate=True).decode()
        assert "@192.0.2.1:1#" in inert and "Remove%20an%20old%20device" in inert
        assert "127.0.0.1" not in inert
        clash_denied = client.get(
            path,
            headers={
                "User-Agent": "Clash/2.0",
                "X-HWID": "qa-device-B",
            },
        )
        assert clash_denied.status_code == 403

        monkeypatch.setitem(mock_settings["hwid"], "forced", True)
        asyncio.run(refresh_caches())
        missing_hwid = client.get(path, headers={"User-Agent": "Happ/2.0"})
        assert missing_hwid.status_code == 200
        assert "HWID" in base64.b64decode(missing_hwid.content).decode()

        monkeypatch.setattr(subscription_env_settings, "dev_allow_unpaid", False)
        commercial_denial = client.get(path, headers=first_headers)
        assert commercial_denial.status_code == 200
        assert "Renew" in base64.b64decode(commercial_denial.content).decode()

        # Commercial admission remains denied. Presentation can independently
        # replace that denial with an inert 200 for a compatible client,
        # allowing its subscription to refresh without issuing usable nodes.
        monkeypatch.setitem(
            mock_settings["subscription"],
            "response_policy",
            {
                "rules": [
                    {
                        "id": "happ-payment",
                        "name": "Payment notice",
                        "ua_match": "contains",
                        "ua_value": "Happ",
                        "reason": "payment_required",
                        "mode": "notice_200",
                    }
                ],
                "notices": {
                    "payment_required": {
                        "ru": {
                            "title": "Подписка требует продления",
                            "lines": ["Продлите подписку"],
                        },
                        "en": {
                            "title": "Subscription renewal required",
                            "lines": ["Renew your subscription"],
                        },
                    },
                },
            },
        )
        asyncio.run(refresh_caches())

        payment_notice = client.get(
            path,
            headers={
                **first_headers,
                "Accept": "*/*",
                "Accept-Language": "ru-RU, en;q=0.8",
            },
        )
        assert payment_notice.status_code == 200
        assert payment_notice.headers["cache-control"] == "no-store"
        assert payment_notice.headers["announce"].startswith("base64:")
        fake_nodes = base64.b64decode(payment_notice.content, validate=True).decode("utf-8")
        assert "@192.0.2.1:1#" in fake_nodes
        assert "Продлите подписку" in unquote(fake_nodes)
        assert "@127.0.0.1:" not in fake_nodes
        assert "vless://" not in fake_nodes

        async def admitted_hwid_count():
            async with TestSession() as session:
                return await session.scalar(
                    select(func.count())
                    .select_from(SubscriptionHWID)
                    .where(SubscriptionHWID.subscription_uuid == created_sub)
                )

        # Presentation 200 is not registration: the rejected device is
        # never added, and commercial admission is still denied.
        assert asyncio.run(admitted_hwid_count()) == 1

        # No global 200 override: a different client retains its real denial,
        # and a browser receives the original commercial HTTP status.
        unsupported_notice = client.get(
            path,
            headers={"User-Agent": "Clash/2.0", "X-HWID": "qa-device-A"},
        )
        assert unsupported_notice.status_code == 403
        browser_denial = client.get(
            path,
            headers={"User-Agent": "Mozilla/5.0", "Accept": "text/html"},
        )
        assert browser_denial.status_code == 403

        # Metadata, usage and HEAD are not configuration feeds. An explicit
        # payment notice must not misrepresent these endpoints as authorized.
        for auxiliary in ("/info", "/raw", "/apps", "/usage"):
            auxiliary_denial = client.get(
                path + auxiliary,
                headers={**first_headers, "Accept": "application/json"},
            )
            assert auxiliary_denial.status_code == 403, (auxiliary, auxiliary_denial.status_code)
        assert client.head(path, headers=first_headers).status_code == 403

        # Operator-defined denial messages also apply after technical expiry
        # and traffic exhaustion, not just commercial and HWID failures.
        monkeypatch.setattr(subscription_env_settings, "dev_allow_unpaid", True)
        monkeypatch.setitem(
            mock_settings["subscription"],
            "response_policy",
            {
                "rules": [
                    {
                        "id": "expired",
                        "name": "Expired message",
                        "ua_value": "Happ",
                        "reason": "subscription_expired",
                        "mode": "notice_200",
                    },
                    {
                        "id": "traffic",
                        "name": "Traffic message",
                        "ua_value": "Happ",
                        "reason": "traffic_limit",
                        "mode": "notice_200",
                    },
                ],
                "notices": {
                    "subscription_expired": {
                        "en": {"title": "Subscription expired", "lines": ["Renew your subscription"]}
                    },
                    "traffic_limit": {"en": {"title": "Traffic exhausted", "lines": ["Buy more traffic"]}},
                },
            },
        )
        asyncio.run(refresh_caches())

        async def set_temporary_subscription_limits(*, expired: bool, exhausted: bool):
            async with TestSession() as session:
                sub = (
                    await session.execute(
                        select(Subscription).where(
                            Subscription.uuid == created_sub,
                        )
                    )
                ).scalar_one()
                sub.expire = datetime.now(UTC) - timedelta(days=1) if expired else None
                sub.data_limit = 100 if exhausted else None
                sub.used_traffic = 100 if exhausted else 0
                await session.commit()

        for reason, expired, exhausted, message in (
            ("subscription_expired", True, False, "Renew%20your%20subscription"),
            ("traffic_limit", False, True, "Buy%20more%20traffic"),
        ):
            asyncio.run(set_temporary_subscription_limits(expired=expired, exhausted=exhausted))
            human = client.get(path, headers=first_headers)
            assert human.status_code == 200, (reason, human.status_code)
            content = base64.b64decode(human.content, validate=True).decode()
            assert message in content and "@192.0.2.1:1#" in content
            assert "@127.0.0.1:" not in content
            denied_native = client.get(
                path,
                headers={
                    "User-Agent": "Clash/2.0",
                    "X-HWID": "qa-device-A",
                },
            )
            assert denied_native.status_code == 403, (reason, denied_native.status_code)
    finally:
        try:
            if created_sub is not None:
                response = client.delete(f"/api/subscriptions/{created_sub}", headers=headers)
                assert response.status_code in (204, 404), response.text
            if created_host is not None:
                response = client.delete(f"/api/host/{created_host}", headers=headers)
                assert response.status_code in (204, 404), response.text
            if created_group is not None:
                delete_group(access_token, created_group["id"])
            if created_core is not None:
                removed_core = client.delete(f"/api/core/{created_core['id']}", headers=headers)
                assert removed_core.status_code == 204, removed_core.text
        finally:
            monkeypatch.setitem(mock_settings["subscription"], "url_prefix", original_prefix)
            monkeypatch.setitem(mock_settings["hwid"], "forced", original_forced)
            monkeypatch.setitem(mock_settings["subscription"], "rules", original_rules)
            if original_policy is None:
                mock_settings["subscription"].pop("response_policy", None)
            else:
                monkeypatch.setitem(mock_settings["subscription"], "response_policy", original_policy)
            if original_display is None:
                mock_settings["subscription"].pop("browser_display", None)
            else:
                monkeypatch.setitem(mock_settings["subscription"], "browser_display", original_display)
            monkeypatch.setitem(mock_settings["subscription"], "announce", original_announce)
            monkeypatch.setitem(mock_settings["subscription"], "announce_url", original_announce_url)
            monkeypatch.setitem(mock_settings["subscription"], "support_url", original_support_url)
            monkeypatch.setitem(mock_settings["subscription"], "allow_browser_config", original_allow_browser_config)
            monkeypatch.setitem(mock_settings["subscription"], "applications", original_applications)
            asyncio.run(refresh_caches())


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
    assert set(snapshot) == {"etag", "config", "hwid"}
    assert {"rules", "response_policy", "device_events"} <= set(snapshot["config"])
    assert "manual_sub_request" not in snapshot["config"]
    assert all("manual_formats" not in rule for rule in snapshot["config"]["rules"])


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

    old_write = client.put(
        "/api/settings",
        headers=headers,
        json={
            "subscription": original["config"],
        },
    )
    assert old_write.status_code == 410, old_write.text
    assert client.get(ACCESS, headers=headers).json()["etag"] == original["etag"]


def test_preview_is_not_a_commercial_grant(access_token):
    headers = auth_headers(access_token)
    policy = {
        "rules": [
            {
                "id": "test-notice",
                "name": "Inert notice",
                "ua_match": "contains",
                "ua_value": "Happ",
                "reason": "device_limit",
                "mode": "notice_200",
            }
        ],
        "notices": {
            "device_limit": {
                "en": {
                    "title": "Device limit",
                    "lines": ["Remove an old device"],
                }
            },
        },
    }
    preview = client.post(
        ACCESS + "/preview",
        headers=headers,
        json={
            "config": policy,
            "user_agent": "Happ/2.0",
            "accept_language": "en",
            "reason": "device_limit",
        },
    )
    assert preview.status_code == 200, preview.text
    result = preview.json()
    assert result["decision"] == "notice_200" and result["status"] == 200
    assert result["wire_format"] == "links_base64"


    assert (
        client.get(
            "/sub/not-a-valid-token",
            headers={
                "User-Agent": "Happ/2.0",
                "Accept": "*/*",
            },
        ).status_code
        == 200
    )
    assert (
        client.get(
            "/sub/not-a-valid-token",
            headers={
                "User-Agent": "Mozilla/5.0",
                "Accept": "text/html",
            },
        ).status_code
        == 404
    )


def test_happ_early_denial_and_preview_are_identical(access_token):
    headers = auth_headers(access_token)
    for locale in ("en", "ru", "fa", "zh"):
        for suffix in ("", "/links", "/clash"):
            response = client.get("/sub/bad-token" + suffix, headers={
                "User-Agent": "Happ/3", "Accept-Language": locale, "Accept": "application/json",
            })
            assert response.status_code == 200
            assert b"@192.0.2.1:1#" in base64.b64decode(response.content, validate=True)
            preview = client.post(ACCESS + "/preview", headers=headers, json={
                "user_agent": "Happ/3", "reason": "invalid_link", "accept_language": locale,
                "accept": "application/json",
            }).json()
            assert preview["internal_status"] == 404
            assert preview["status"] == 200 and preview["body"] == response.text
            assert preview["preview_text"] == base64.b64decode(response.headers["sub-info-text"][7:]).decode()
            assert preview["response_headers"]["announce"] == response.headers["announce"]


def test_full_draft_precedence_overrides_and_device_simulation(access_token):
    headers = auth_headers(access_token)
    draft = client.get(ACCESS, headers=headers).json()["config"]
    draft["rules"] = [
        {"pattern": "^Phone", "patterns": ["^Other"], "target": "links_base64",
         "responses": [{"id": "limit", "name": "Limit", "reason": "device_limit", "status": 409,
                        "preset": "custom", "translations": {"ru": {"lines": ["Уберите устройство"]}}}]},
        {"pattern": ".*", "target": "clash"},
    ]
    draft["response_policy"] = {
        "presets": {"custom": {"base": "device_limit", "name": "Quota",
                                "translations": {"ru": {"title": "Лимит"}}}},
        "common": {"unsupported_client": {"id": "manual", "name": "Manual", "reason": "unsupported_client",
                                            "status": 415, "response_headers": {"X-Reason": "format"}}},
    }

    def preview(**changes):
        response = client.post(ACCESS + "/preview", headers=headers, json={
            "draft": draft, "reason": "allowed", "user_agent": "Other/2", "accept_language": "ru",
            "device": "new", "device_count": 1, "role": {"mode": "override", "fallback_limit": 1}, **changes,
        })
        assert response.status_code == 200, response.text
        return response.json()

    blocked = preview(reason="unsupported_client", device="missing")
    assert blocked["status"] == 415 and blocked["internal_status"] == 406
    assert blocked["response_headers"]["x-reason"] == "format"
    quota = preview()
    assert quota["status"] == 409 and quota["matches"] == [0, 1]
    assert quota["sources"] == {"title": "preset/ru", "lines": "response/ru", "text": "system/ru"}
    assert quota["preview_lines"] == ["Уберите устройство"] and quota["preview_title"] == "Лимит"
    assert preview(device_limit=0)["decision"] == "normal_subscription"
    assert preview(device="known")["decision"] == "normal_subscription"
    draft["commercial_access_webhook"]["enabled"] = True
    assert preview(reason="payment_required", webhook="allow")["reason"] == "device_limit"
    assert preview(reason="payment_required", webhook="timeout")["reason"] == "webhook_timeout"
    assert preview(reason="traffic_limit", webhook="allow")["reason"] == "traffic_limit"
    draft["rules"][0]["blocked"] = True
    assert preview()["reason"] == "client_blocked"


def test_happ_all_feed_denials_replace_config_in_four_languages(monkeypatch, mock_settings):
    from app.models.subscription_response_policy import KNOWN_REASONS
    from app.routers.subscription import subscription_operator
    from app.subscription.response_policy import Denial

    async def refuse(*args, **kwargs):
        raise Denial(reason, "never expose this detail", status)

    monkeypatch.setattr(subscription_operator, "user_subscription", refuse)
    for reason in KNOWN_REASONS:
        status = {"invalid_link": 404, "service_unavailable": 503, "webhook_timeout": 503,
                  "unsupported_client": 406, "rate_limited": 429}.get(reason, 403)
        messages = set()
        for locale in ("en", "ru", "fa", "zh"):
            response = client.get("/sub/test", headers={
                "User-Agent": "Happ/4.1.3/Windows", "Accept-Language": locale,
            })
            assert response.status_code == 200
            payload = base64.b64decode(response.content, validate=True).decode()
            assert all("@192.0.2.1:1#" in line for line in payload.splitlines())
            assert "never expose" not in unquote(payload)
            assert response.headers["announce"].startswith("base64:")
            assert response.headers["sub-info-text"].startswith("base64:")
            messages.add(payload)
        assert len(messages) == 4


def test_happ_missing_token_and_trailing_slash_do_not_redirect():
    headers = {"User-Agent": "Happ/4.1.3/Windows"}
    for path in ("/sub", "/sub/", "/sub/bad/links/", "/sub/bad/not-a-format/"):
        response = client.get(path, headers=headers, follow_redirects=False)
        assert response.status_code == 200, path
        assert b"@192.0.2.1:1#" in base64.b64decode(response.content, validate=True)
    for path in ("/sub/bad/info/", "/sub/bad/apps/", "/sub/bad/raw/", "/sub/bad/usage/"):
        assert client.get(path, headers=headers, follow_redirects=False).status_code == 404, path
    assert client.get("/sub/", headers={"User-Agent": "Clash"}).status_code == 404
