"""One response presenter for subscription access denials."""

from fastapi import HTTPException
from fastapi.responses import Response

from app.settings import subscription_settings
from app.subscription.response_policy import (
    accepts_browser_html,
    client_language,
    evaluate_response,
    failure_reason,
    matching_rule,
    notice_for_reason,
    render_browser_refusal,
)


async def response_for_failure(
    exc: HTTPException, *, client_accept: str,
    user_agent: str = "", accept_language: str = "",
    client_format: str | None = None,
) -> Response | None:
    """Format a denial without overriding real authorization or generating VPN access."""
    reason = failure_reason(exc)
    if reason is None:
        return None
    policy = (await subscription_settings()).response_policy
    response = evaluate_response(
        policy, reason=reason, user_agent=user_agent, accept=client_accept,
        language=accept_language, client_format=client_format,
    )
    if response is not None:
        return response

    rule = matching_rule(policy, user_agent, reason)
    if rule is not None and rule.mode == "http_error":
        language = client_language(accept_language)
        notice = notice_for_reason(policy, reason, language)
        if notice is not None and accepts_browser_html(client_accept):
            return render_browser_refusal(
                notice, status=exc.status_code, language=language,
                response_headers=rule.response_headers,
            )
        if notice is not None:
            exc.detail = "\n".join((notice.title, *notice.lines))
        if rule.response_headers:
            exc.headers = {
                **(exc.headers or {}),
                **rule.response_headers,
                "Cache-Control": "no-store",
            }
    return None
