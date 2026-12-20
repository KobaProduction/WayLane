"""Render subscription response policies; never grant VPN authorization."""

import base64
from dataclasses import dataclass
from html import escape
from urllib.parse import quote

from fastapi import HTTPException
from fastapi.responses import HTMLResponse, JSONResponse, Response

from app.models.settings import SubRule, Subscription
from app.models.subscription_response_policy import Locale, Notice, ResponsePolicy, ResponseRule
from app.subscription.adapters.response_presets import BUILTINS, Message, resolve_message
from app.subscription.domain.delivery_policy import (
    LOCALES as _LOCALES,
    RefusalPlan,
    accepts_browser_html as _accepts_browser_html,
    accepts_inert_text as _accepts_inert_text,
    choose_delivery,
    client_language as _client_language,
    generic_failure_reason,
    is_happ as _is_happ,
    matching_refusal,
    plan_refusal,
    preferred_rule,
)

LOCALES = _LOCALES
accepts_browser_html = _accepts_browser_html
accepts_inert_text = _accepts_inert_text
client_language = _client_language
is_happ = _is_happ
# RFC 5737 TEST-NET-1 cannot route to a production VPN server.
INERT_LINK_PREFIX = (
    "ss://Y2hhY2hhMjAtaWV0Zi1wb2x5MTMwNTp2NlB3M2FUbEctM0VJX05hV3M0akZVc0FZWFY3UzM2dQ==@192.0.2.1:1#"
)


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
    choice = choose_delivery(
        settings.rules, settings.response_policy.rules,
        agent=agent, accept=accept, browser_disabled=settings.disable_sub_template,
    )
    rejection = choice.rejection
    fault = Denial(rejection.reason, rejection.detail, rejection.status) if rejection else None
    return Delivery(choice.client, choice.target, choice.browser, fault, choice.matches)


def legacy_link_notice(policy: ResponsePolicy, language: str) -> str:
    locale = client_language(language, policy.default_language)
    return policy.legacy_link.get(locale) or BUILTINS["legacy_link"][locale].text


def add_migration_announcement(headers: dict[str, str], message: str) -> None:
    announcements = [message]
    for key in list(headers):
        if key.lower() == "announce":
            encoded = headers.pop(key)
            if encoded.startswith("base64:"):
                encoded = base64.b64decode(encoded[7:]).decode()
            if encoded:
                announcements.append(encoded)
    headers["announce"] = "base64:" + base64.b64encode("\n".join(announcements).encode()).decode()


def matching_rule(policy: ResponsePolicy, user_agent: str, reason: str) -> ResponseRule | None:
    return matching_refusal(policy.rules, user_agent, reason)


def failure_reason(exc: HTTPException) -> str | None:
    if isinstance(exc, Denial):
        return exc.reason
    return generic_failure_reason(exc.status_code)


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
    rule = preferred_rule(
        client.responses if client else (), policy.rules, policy.common, agent=user_agent, reason=reason,
    )
    locale = client_language(language, policy.default_language)
    message = resolve_message(policy, reason, locale, rule)
    plan = plan_refusal(
        rule, reason=reason, happ=happ, accept=accept, format_name=client_format,
        use_default=reason in policy.defaults, status=status,
    )
    response = _present_response(plan, message, locale, happ=happ)
    if response is None:
        return Presentation(None, rule, None, locale, None)
    return Presentation(response, rule, message, locale, plan.wire)


def _present_response(plan: RefusalPlan, message: Message, locale: Locale, *, happ: bool) -> Response | None:
    if plan.kind == "inert":
        return _inert_response(plan, message, happ=happ)
    if plan.kind == "html":
        return render_browser_refusal(
            message.notice, status=plan.status, language=locale, response_headers=plan.headers,
        )
    if plan.kind == "json":
        detail = "\n".join(dict.fromkeys([message.notice.title, message.text, *message.notice.lines]))
        return JSONResponse(
            {"detail": detail}, status_code=plan.status, headers={**plan.headers, "Cache-Control": "no-store"},
        )
    return None


def _inert_response(plan: RefusalPlan, message: Message, *, happ: bool) -> Response:
    response = render_inert_notice(
        message.notice, as_base64=plan.wire == "links_base64", response_headers=plan.headers,
    )
    if happ:
        response.headers["sub-info-text"] = "base64:" + base64.b64encode(message.text.encode()).decode()
    return response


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
