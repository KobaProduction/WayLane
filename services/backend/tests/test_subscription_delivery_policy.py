"""Native subscription response selection and denial safety."""

import base64
from ipaddress import ip_address
from types import SimpleNamespace
from unittest.mock import patch
from urllib.parse import unquote, urlsplit

import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from app.models.subscription_response_policy import Notice, ResponsePolicy, ResponseRule
from app.subscription.access_response import response_for_failure
from app.subscription.response_policy import (
    client_language,
    evaluate_response,
    failure_reason,
    matches_success_denial,
    matching_rule,
    notice_for_reason,
)


def policy() -> ResponsePolicy:
    return ResponsePolicy(
        rules=[
            ResponseRule(id="notice", name="Happ notice", ua_value="happ", reason="device_limit", mode="notice_200"),
            ResponseRule(id="clash", name="Clash HTTP", ua_value="clash", reason="device_limit", mode="http_error"),
            ResponseRule(id="block", name="Blocked client", ua_value="restricted", reason="client_blocked"),
        ],
        notices={
            "device_limit": {
                "ru": Notice(title="Лимит устройств", lines=["Лимит достигнут", "Удалите старое устройство"]),
                "en": Notice(title="Device limit", lines=["Remove an old device"]),
            }
        },
    )


def test_ordered_user_agent_selection_and_english_language_fallback():
    config = policy()
    assert matching_rule(config, "Happ/2.0", "device_limit").id == "notice"
    assert matching_rule(config, "Clash/2.0", "device_limit").id == "clash"
    assert matching_rule(config, "Unknown", "device_limit") is None
    assert matches_success_denial(config, "restricted-client/3.0")
    assert not matches_success_denial(config, "Happ")
    assert client_language("ru-RU, en;q=0.4") == "ru"
    assert client_language("fa;q=0.8,en;q=0.9") == "en"
    assert client_language("fr-FR,zz") == "en"
    assert notice_for_reason(config, "device_limit", "zh").title == "Device limit"


def test_unknown_client_may_receive_explicit_safe_installation_notice():
    policy = ResponsePolicy(
        rules=[
            ResponseRule(
                id="unsupported",
                name="Recommend client",
                reason="unsupported_client",
                mode="notice_200",
            )
        ],
        notices={
            "unsupported_client": {
                "en": Notice(
                    title="Unsupported VPN client",
                    lines=["Install Happ or V2RayTun"],
                )
            }
        },
    )
    reply = evaluate_response(
        policy,
        reason="unsupported_client",
        user_agent="UnknownClient/1.0",
        accept="*/*",
        language="en",
        client_format=None,
    )
    assert reply is not None and reply.status_code == 200
    message = base64.b64decode(reply.body, validate=True).decode("utf-8")
    assert "Install%20Happ%20or%20V2RayTun" in message
    assert "@192.0.2.1:1#" in message
    assert (
        evaluate_response(
            policy,
            reason="unsupported_client",
            user_agent="Clash/2",
            accept="application/yaml",
            language="en",
            client_format=None,
        )
        is None
    )
    assert (
        evaluate_response(
            policy,
            reason="unsupported_client",
            user_agent="Clash/2",
            accept="*/*",
            language="en",
            client_format="clash",
        )
        is None
    )


def test_notice_requires_an_english_fallback():
    with pytest.raises(ValidationError, match="English fallback"):
        ResponsePolicy(
            notices={
                "device_limit": {"ru": Notice(title="Лимит", lines=["Удалите устройство"])},
            }
        )


def test_notice_200_contains_only_inert_links_and_no_granted_endpoints():
    config = policy()
    response = evaluate_response(
        config,
        reason="device_limit",
        user_agent="Happ/2.0",
        accept="*/*",
        client_format="links_base64",
        language="ru",
    )
    assert response and response.status_code == 200 and response.headers["Cache-Control"] == "no-store"
    decoded = base64.b64decode(response.body).decode("utf-8").splitlines()
    assert len(decoded) == 2
    assert all(urlsplit(url).hostname == "192.0.2.1" and urlsplit(url).port == 1 for url in decoded)
    assert all(not ip_address(urlsplit(url).hostname).is_global for url in decoded)
    assert unquote(decoded[0].split("#", 1)[1]) == "Лимит достигнут"
    for target, accept in [
        ("clash", "*/*"),
        ("xray", "*/*"),
        ("links_base64", "text/html"),
        ("links_base64", "application/json"),
        ("wireguard", "*/*"),
        (None, "*/*"),
    ]:
        assert (
            evaluate_response(
                config, reason="device_limit", user_agent="Happ/2.0", accept=accept, client_format=target, language="en"
            )
            is None
        )
    with pytest.raises(ValidationError, match="Invalid subscription tokens"):
        ResponsePolicy(
            rules=[ResponseRule(id="deny", name="Deny", reason="invalid_link", mode="notice_200")],
            notices={"invalid_link": {"en": Notice(title="Invalid", lines=["No access"])}},
        )


@pytest.mark.parametrize(
    ("reason", "status", "detail"),
    [
        ("payment_required", 403, "Subscription payment required"),
        ("commercial_denied", 403, "Subscription access denied"),
        ("subscription_expired", 403, "Subscription expired"),
        ("traffic_limit", 403, "Subscription traffic limit reached"),
        ("device_limit", 403, "Device limit reached"),
        ("hwid_required", 403, "HWID header required"),
        ("client_blocked", 403, "Client blocked by delivery policy"),
        ("access_denied", 403, "Access denied"),
        ("rate_limited", 429, "Too many requests"),
    ],
)
def test_configured_denial_reasons_can_use_inert_happ_notice(reason, status, detail):
    config = ResponsePolicy(
        rules=[
            ResponseRule(
                id="notice",
                name="Happ notice",
                ua_value="Happ",
                reason=reason,
                mode="notice_200",
            )
        ],
        notices={reason: {"en": Notice(title="Access unavailable", lines=["Review your subscription"])}},
    )
    assert failure_reason(HTTPException(status, detail)) == reason
    response = evaluate_response(
        config,
        reason=reason,
        user_agent="Happ/2.0",
        accept="*/*",
        language="en",
        client_format="links_base64",
    )
    assert response is not None and response.status_code == 200
    decoded = base64.b64decode(response.body, validate=True).decode()
    assert "Review%20your%20subscription" in decoded
    assert "@192.0.2.1:1#" in decoded
    assert "vless://" not in decoded
    assert (
        evaluate_response(
            config,
            reason=reason,
            user_agent="Clash/2",
            accept="*/*",
            language="en",
            client_format="clash",
        )
        is None
    )


def test_rejects_old_policy_flags_and_unsafe_headers():
    with pytest.raises(ValidationError):
        ResponsePolicy(enabled=True)
    with pytest.raises(ValidationError):
        ResponsePolicy(external_denial_codes=["DENIED"])
    with pytest.raises(ValidationError):
        ResponseRule(id="x", name="x", reason="external:BOT_ERROR")
    for headers in [
        {"Set-Cookie": "token=abc"},
        {"X-Bad": "line\r\nnext"},
        {"Content-Security-Policy": "default-src *"},
        {"X-Upper": "ü"},
    ]:
        with pytest.raises(ValidationError):
            ResponseRule(id="x", name="x", reason="device_limit", response_headers=headers)


def test_errors_are_classified_without_creating_new_grants():
    assert failure_reason(HTTPException(404, "Invalid link")) == "invalid_link"
    assert failure_reason(HTTPException(403, "Device limit reached")) == "device_limit"
    assert failure_reason(HTTPException(403, "HWID header required")) == "hwid_required"
    assert failure_reason(HTTPException(403, "Subscription payment required")) == "payment_required"
    assert failure_reason(HTTPException(503, "Core unavailable")) is None


@pytest.mark.asyncio
async def test_response_for_failure_uses_one_config_and_keeps_real_error_status():
    config = ResponsePolicy(
        rules=[
            ResponseRule(
                id="deny",
                name="Deny",
                reason="device_limit",
                mode="http_error",
                response_headers={"X-Reason": "Device-limit"},
            )
        ],
        notices={"device_limit": {"en": Notice(title="Too many devices", lines=["Remove an old device"])}},
    )

    async def settings():
        return SimpleNamespace(response_policy=config)

    with patch("app.subscription.access_response.subscription_settings", settings):
        error = HTTPException(403, "Device limit reached")
        response = await response_for_failure(
            error,
            client_accept="text/html",
            user_agent="Happ",
            accept_language="en",
            client_format="links_base64",
        )
        assert response is not None and response.status_code == 403
        assert b"Too many devices" in response.body
        assert response.headers["X-Reason"] == "Device-limit"

        error = HTTPException(403, "Device limit reached")
        assert (
            await response_for_failure(
                error,
                client_accept="application/json",
                user_agent="Happ",
                accept_language="en",
                client_format="clash",
            )
            is None
        )
        assert error.status_code == 403 and "Too many devices" in error.detail

        # No notice can transform failed Core admission into HTTP 200.
        assert (
            await response_for_failure(
                HTTPException(503, "Core unavailable"),
                client_accept="*/*",
                user_agent="Happ",
                client_format="links_base64",
            )
            is None
        )
