"""Render subscription response policies; never grant VPN authorization."""

import base64
from html import escape
from urllib.parse import quote

from fastapi import HTTPException
from fastapi.responses import HTMLResponse, Response

from app.models.subscription_response_policy import Locale, Notice, ResponsePolicy, ResponseRule

LOCALES: tuple[Locale, ...] = ("ru", "en", "fa", "zh")
# RFC 5737 TEST-NET-1 cannot route to a production VPN server.
INERT_LINK_PREFIX = (
    "ss://Y2hhY2hhMjAtaWV0Zi1wb2x5MTMwNTp2NlB3M2FUbEctM0VJX05hV3M0akZVc0FZWFY3UzM2dQ==@192.0.2.1:1#"
)


def client_language(header: str) -> Locale:
    """Weighted Accept-Language, falling back to English."""
    accepted: list[tuple[float, int, Locale]] = []
    for position, entry in enumerate(header[:512].split(",")):
        bits = entry.strip().split(";")
        primary = bits[0].strip().lower().split("-", 1)[0]
        if primary not in LOCALES:
            continue
        try:
            quality = next(
                (float(bit.strip()[2:]) for bit in bits[1:] if bit.strip().startswith("q=")), 1.0,
            )
        except ValueError:
            continue
        if 0 < quality <= 1:
            accepted.append((quality, -position, primary))
    return max(accepted)[2] if accepted else "en"


def matching_rule(policy: ResponsePolicy, user_agent: str, reason: str) -> ResponseRule | None:
    agent = user_agent[:512].casefold()
    for rule in policy.rules:
        if not rule.active or rule.reason != reason:
            continue
        value = rule.ua_value.casefold()
        if not value or (
            rule.ua_match == "contains" and value in agent
        ) or (
            rule.ua_match == "prefix" and agent.startswith(value)
        ) or (rule.ua_match == "exact" and agent == value):
            return rule
    return None


def failure_reason(exc: HTTPException) -> str | None:
    if exc.status_code == 503:
        return None
    if exc.status_code == 404:
        return "invalid_link"
    if exc.status_code == 406:
        return "unsupported_client"
    if exc.status_code == 429:
        return "rate_limited"
    if exc.status_code != 403:
        return None
    detail = str(exc.detail).casefold()
    if "subscription payment required" in detail:
        return "payment_required"
    if "subscription expired" in detail:
        return "subscription_expired"
    if "subscription traffic limit" in detail:
        return "traffic_limit"
    if "device limit" in detail:
        return "device_limit"
    if "hwid header" in detail:
        return "hwid_required"
    if "client blocked by delivery policy" in detail:
        return "client_blocked"
    if "subscription access denied" in detail:
        return "commercial_denied"
    return "access_denied"


def notice_for_reason(policy: ResponsePolicy, reason: str, language: Locale) -> Notice | None:
    notices = policy.notices.get(reason) or {}
    return notices.get(language) or notices.get("en")


def render_inert_notice(
    notice: Notice, *, as_base64: bool, response_headers: dict[str, str] | None = None,
) -> Response:
    """A notice-only payload with no routable VPN endpoints."""
    text = "\n".join(INERT_LINK_PREFIX + quote(line, safe="") for line in notice.lines)
    body = base64.b64encode(text.encode("utf-8")) if as_base64 else text.encode("utf-8")
    title = base64.b64encode(notice.title.encode("utf-8")).decode("ascii").rstrip("=")
    return Response(
        content=body, status_code=200, media_type="text/plain; charset=utf-8",
        headers={
            **(response_headers or {}), "announce": f"base64:{title}",
            "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
        },
    )


def render_browser_refusal(
    notice: Notice, *, status: int, language: Locale,
    response_headers: dict[str, str] | None = None,
) -> HTMLResponse:
    title = escape(notice.title)
    lines = "".join(f"<li>{escape(line)}</li>" for line in notice.lines)
    direction = "rtl" if language == "fa" else "ltr"
    markup = (
        '<!doctype html><html lang="' + language + '" dir="' + direction + '">'
        '<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
        "<title>" + title + "</title><style>"
        "body{font:1rem/1.6 system-ui,sans-serif;max-width:42rem;margin:10vh auto;padding:1.5rem;}"
        "main{border:1px solid #9997;border-radius:.8rem;padding:1.5rem;}"
        "h1{font-size:1.4rem;}li{margin:.5rem 0;}"
        "</style></head><body><main><h1>" + title + "</h1><ul>" + lines + "</ul></main></body></html>"
    )
    return HTMLResponse(
        content=markup, status_code=status,
        headers={
            **(response_headers or {}),
            "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
        },
    )


def evaluate_response(
    policy: ResponsePolicy, *, reason: str, user_agent: str, accept: str,
    language: str, client_format: str | None,
) -> Response | None:
    rule = matching_rule(policy, user_agent, reason)
    if rule is None or rule.mode == "http_error":
        return None
    if reason == "invalid_link":
        return None
    if reason == "unsupported_client" and client_format in (None, "block"):
        # Valid token, explicit operator rule, but no client renderer. Offer
        # a best-effort inert Base64 link list; never invent working nodes.
        # A JSON/YAML/HTML client cannot safely consume this representation.
        client_format = "links_base64"
    if any(value in accept.lower() for value in (
        "text/html", "application/json", "application/yaml", "text/yaml",
        "application/zip", "application/octet-stream",
    )):
        return None
    if client_format not in ("links", "links_base64"):
        return None
    notice = notice_for_reason(policy, reason, client_language(language))
    if notice is None:
        return None
    return render_inert_notice(
        notice, as_base64=client_format == "links_base64",
        response_headers=rule.response_headers,
    )


def matches_success_denial(policy: ResponsePolicy, user_agent: str) -> bool:
    return matching_rule(policy, user_agent, "client_blocked") is not None
