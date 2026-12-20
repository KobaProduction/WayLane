"""One response presenter for subscription feed requests, including early denials."""

import logging
from collections.abc import Awaitable, Callable
from functools import partial

from fastapi import HTTPException, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.routing import APIRoute
from opentelemetry import metrics

from app.models.subscription_response_policy import ResponsePolicy
from app.settings import subscription_settings
from app.subscription.response_policy import Presentation, failure_reason, is_happ, render_denial, select_delivery

logger = logging.getLogger("app.subscription.access_response")
refusals = metrics.get_meter("app.subscription.access_response").create_counter("waylane.subscription.refusals")


async def response_for_failure(
    exc: HTTPException,
    *,
    client_accept: str,
    user_agent: str = "",
    accept_language: str = "",
) -> Response | None:
    reason = failure_reason(exc)
    happ = is_happ(user_agent)
    if not reason and not happ:
        return None
    outcome = reason or "service_unavailable"
    result = await _render_failure(outcome, exc.status_code, client_accept, user_agent, accept_language, happ=happ)
    status = result.response.status_code if result.response else exc.status_code
    _record_failure(outcome, exc.status_code, status)
    return result.response


async def _render_failure(
    reason: str, status: int, accept: str, agent: str, language: str, *, happ: bool,
) -> Presentation:
    render = partial(render_denial, reason=reason, user_agent=agent, accept=accept, language=language, status=status)
    try:
        settings = await subscription_settings()
        delivery = select_delivery(settings, agent, accept)
        return render(settings.response_policy, client_format=delivery.target, client=delivery.client)
    except Exception:
        if not happ:
            raise
        logger.error("Happ feed settings unavailable, using built-in notice")
        return render(ResponsePolicy(), client_format=None)


def _record_failure(reason: str, internal_status: int, http_status: int) -> None:
    refusals.add(1, {"reason": reason, "internal_status": internal_status, "http_status": http_status})
    logger.info("Subscription refused reason=%s internal=%s http=%s", reason, internal_status, http_status)


def _feed_refusal(error: Exception, *, happ: bool) -> HTTPException | None:
    if isinstance(error, HTTPException):
        return error
    if not happ:
        return None
    if isinstance(error, RequestValidationError):
        return HTTPException(406)
    logger.error("Happ feed failed (%s)", type(error).__name__)
    return HTTPException(503)


async def _subscription_feed(handler: Callable[[Request], Awaitable[Response]], request: Request) -> Response:
    agent = request.headers.get("user-agent", "")
    happ = is_happ(agent)
    try:
        response = await handler(request)
    except Exception as error:
        refusal = _feed_refusal(error, happ=happ)
        if refusal is None:
            raise
        fallback = await response_for_failure(
            refusal, client_accept=request.headers.get("accept", ""), user_agent=agent,
            accept_language=request.headers.get("accept-language", ""),
        )
        if fallback is None:
            raise
        return fallback
    if happ:
        response.headers.setdefault("sub-info-text", "0")
    return response


class SubscriptionRoute(APIRoute):
    def get_route_handler(self):
        handler = super().get_route_handler()
        if self.endpoint.__name__ not in {"missing_subscription_token", "user_subscription", "invalid_subscription_path"}:
            return handler
        return partial(_subscription_feed, handler)
