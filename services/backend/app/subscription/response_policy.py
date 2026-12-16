"""Render subscription response policies; never grant VPN authorization."""

import base64
import re
from dataclasses import dataclass
from html import escape
from urllib.parse import quote

from fastapi import HTTPException
from fastapi.responses import HTMLResponse, JSONResponse, Response

from app.models.settings import ConfigFormat, SubRule, Subscription
from app.models.subscription_response_policy import Locale, Notice, ResponsePolicy, ResponseRule
from app.subscription.presets import Message, resolve_message

LOCALES: tuple[Locale, ...] = ("ru", "en", "fa", "zh")
# RFC 5737 TEST-NET-1 cannot route to a production VPN server.
INERT_LINK_PREFIX = (
    "ss://Y2hhY2hhMjAtaWV0Zi1wb2x5MTMwNTp2NlB3M2FUbEctM0VJX05hV3M0akZVc0FZWFY3UzM2dQ==@192.0.2.1:1#"
)


def is_happ(agent: str) -> bool:
    return bool(re.search(r"(?i)(?:^|[ (;/])happ(?=$|[ /;()_-]|\d)", agent))


class Denial(HTTPException):
    def __init__(self, reason: str, detail: str, status: int = 403):
        super().__init__(status, detail, headers={"Cache-Control": "no-store"})
        self.reason = reason


@dataclass(frozen=True)
class Delivery:
    client: SubRule | None
    target: str | None
    browser: bool
    rejection: Denial | None
    matches: list[int]


def select_delivery(settings: Subscription, agent: str, accept: str) -> Delivery:
    matches = [index for index, rule in enumerate(settings.rules) if rule.matches(agent)]
    client = settings.rules[matches[0]] if matches else None
    browser = not is_happ(agent) and not settings.disable_sub_template and accepts_browser_html(accept)
    target = client.target.value if client else None
    blocked = (client and client.blocked) or matches_success_denial(settings.response_policy, agent)
    rejection = None
    if blocked:
        rejection = Denial("client_blocked", "Client blocked by delivery policy")
    elif not browser and target in (None, ConfigFormat.block):
        rejection = Denial("unsupported_client", "Client not supported", 406)
    return Delivery(client, target, browser, rejection, matches)


def client_language(header: str, default: Locale = "en") -> Locale:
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
    return max(accepted)[2] if accepted else default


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
    if isinstance(exc, Denial):
        return exc.reason
    return {403: "access_denied", 404: "invalid_link", 406: "unsupported_client",
            429: "rate_limited", 503: "service_unavailable"}.get(exc.status_code)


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


def _parse_qvalue(value: str) -> float:
    """Parse the RFC qvalue form: 0..1 with at most three fractional digits."""
    if value in {"0", "1"}:
        return float(value)
    if value.startswith("0.") and len(value[2:]) <= 3 and all(char in "0123456789" for char in value[2:]):
        return float(value)
    if value.startswith("1.") and len(value[2:]) <= 3 and all(char == "0" for char in value[2:]):
        return 1.0
    return 0.0


def _parse_accept_header(accept: str) -> list[tuple[str, float]]:
    """Parse media ranges and normalize malformed or out-of-range qvalues to zero."""
    accepted: list[tuple[str, float]] = []
    for entry in accept.split(","):
        parts = entry.strip().split(";")
        media_type = parts[0].strip().lower()
        if "/" not in media_type:
            continue
        quality = 1.0
        for parameter in parts[1:]:
            key, separator, value = parameter.strip().partition("=")
            if separator and key.strip().lower() == "q":
                quality = _parse_qvalue(value.strip()) if separator else 0.0
                break
        accepted.append((media_type, quality))
    return accepted


def _quality_for(accepted: list[tuple[str, float]], media_type: str) -> float:
    """Resolve a representation's quality using the most specific matching range."""
    exact = [quality for candidate, quality in accepted if candidate == media_type]
    if exact:
        return max(exact)

    major_type = media_type.split("/", 1)[0]
    type_wildcard = f"{major_type}/*"
    wildcard = [quality for candidate, quality in accepted if candidate == type_wildcard]
    if wildcard:
        return max(wildcard)

    any_type = [quality for candidate, quality in accepted if candidate == "*/*"]
    return max(any_type, default=0.0)


def accepts_browser_html(accept: str) -> bool:
    """Recognize browser intent only when explicit HTML is not less preferred than plain text."""
    if not accept or len(accept) > 2048:
        return False

    accepted = _parse_accept_header(accept)
    browser_types = ("text/html", "application/xhtml+xml")
    explicitly_accepted = [
        media_type for media_type in browser_types
        if any(candidate == media_type and quality > 0 for candidate, quality in accepted)
    ]
    if not explicitly_accepted:
        return False

    html_quality = max(_quality_for(accepted, media_type) for media_type in explicitly_accepted)
    plain_quality = _quality_for(accepted, "text/plain")
    return html_quality > 0 and html_quality >= plain_quality


def accepts_inert_text(accept: str) -> bool:
    """Allow inert text only when text is acceptable and explicit formats do not conflict."""
    if not accept.strip():
        return True
    if len(accept) > 2048:
        return False

    accepted = _parse_accept_header(accept)
    if _quality_for(accepted, "text/plain") <= 0 or accepts_browser_html(accept):
        return False

    # Preserve the product rule that an explicit non-text client request must
    # opt into text explicitly; a generic */* fallback is not sufficient.
    explicit_text = any(
        media_type in {"text/plain", "text/*"} and quality > 0
        for media_type, quality in accepted
    )
    explicit_non_text = any(
        media_type not in {
            "*/*", "text/plain", "text/*", "text/html", "application/xhtml+xml",
        }
        and quality > 0
        for media_type, quality in accepted
    )
    return not explicit_non_text or explicit_text


@dataclass(frozen=True)
class Presentation:
    response: Response | None
    rule: ResponseRule | None
    message: Message | None
    language: Locale
    wire_format: str | None


def present(policy: ResponsePolicy, *, reason: str, user_agent: str, accept: str, language: str,
            client_format: str | None, client: SubRule | None = None, status: int = 403) -> Presentation:
    happ = is_happ(user_agent)
    rule = next((r for r in client.responses if r.active and r.reason == reason), None) if client else None
    rule = rule or matching_rule(policy, user_agent, reason)
    rule = rule or policy.common.get(reason)
    locale = client_language(language, policy.default_language)
    message = resolve_message(policy, reason, locale, rule)
    headers = {k: v for k, v in rule.response_headers.items() if k.lower() != "new-url"} if rule else {}
    if reason == "unsupported_client" and client_format in (None, "block"):
        client_format = "links_base64"
    if happ or (rule and rule.mode == "notice_200" and accepts_inert_text(accept)
                and client_format in ("links", "links_base64")):
        if happ:
            headers = {key: value for key, value in headers.items()
                       if not key.lower().startswith(("sub-expire", "sub-info-"))}
        wire = "links_base64" if happ else client_format
        response = render_inert_notice(message.notice, as_base64=wire == "links_base64", response_headers=headers)
        if happ:
            response.headers["sub-info-text"] = "base64:" + base64.b64encode(message.text.encode()).decode()
        return Presentation(response, rule, message, locale, wire)
    if (rule and rule.mode == "http_error") or (not rule and reason in policy.defaults):
        code = (rule and rule.status) or status
        if accepts_browser_html(accept):
            response = render_browser_refusal(message.notice, status=code, language=locale, response_headers=headers)
        else:
            detail = "\n".join(dict.fromkeys([message.notice.title, message.text, *message.notice.lines]))
            response = JSONResponse({"detail": detail}, status_code=code, headers={**headers, "Cache-Control": "no-store"})
        return Presentation(response, rule, message, locale, None)
    return Presentation(None, rule, None, locale, None)


def render_denial(policy: ResponsePolicy, **kwargs) -> Presentation:
    """Render a wire response even if negotiation rejected the requested notice."""
    result = present(policy, **kwargs)
    if result.response is not None:
        return result
    reason = kwargs["reason"]
    status = kwargs["status"]
    notice = resolve_message(policy, reason, result.language, None)
    if accepts_browser_html(kwargs["accept"]):
        response = render_browser_refusal(notice.notice, status=status, language=result.language)
    else:
        response = JSONResponse({"detail": "\n".join(notice.notice.lines)}, status_code=status,
                                headers={"Cache-Control": "no-store"})
    return Presentation(response, result.rule, notice, result.language, None)


def evaluate_response(policy: ResponsePolicy, **kwargs) -> Response | None:
    return present(policy, **kwargs).response


def matches_success_denial(policy: ResponsePolicy, user_agent: str) -> bool:
    return matching_rule(policy, user_agent, "client_blocked") is not None
