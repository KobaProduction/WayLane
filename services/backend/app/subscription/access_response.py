"""One response presenter for subscription feed requests, including early denials."""

import logging

from fastapi import HTTPException, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.routing import APIRoute
from opentelemetry import metrics

from app.models.subscription_response_policy import ResponsePolicy
from app.settings import subscription_settings
from app.subscription.response_policy import failure_reason, is_happ, render_denial, select_delivery

logger = logging.getLogger(__name__)
refusals = metrics.get_meter(__name__).create_counter("waylane.subscription.refusals")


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
    reason = reason or "service_unavailable"
    try:
        settings = await subscription_settings()
        delivery = select_delivery(settings, user_agent, client_accept)
        result = render_denial(
            settings.response_policy,
            reason=reason,
            user_agent=user_agent,
            accept=client_accept,
            language=accept_language,
            client_format=delivery.target,
            client=delivery.client,
            status=exc.status_code,
        )
    except Exception:
        if not happ:
            raise
        logger.error("Happ feed settings unavailable, using built-in notice")
        result = render_denial(
            ResponsePolicy(),
            reason=reason,
            user_agent=user_agent,
            accept=client_accept,
            language=accept_language,
            client_format=None,
            status=exc.status_code,
        )
    refusals.add(
        1,
        {
            "reason": reason,
            "internal_status": exc.status_code,
            "http_status": result.response.status_code if result.response else exc.status_code,
        },
    )
    logger.info(
        "Subscription refused reason=%s internal=%s http=%s",
        reason,
        exc.status_code,
        result.response.status_code if result.response else exc.status_code,
    )
    return result.response


class SubscriptionRoute(APIRoute):
    def get_route_handler(self):
        handler = super().get_route_handler()
        if self.endpoint.__name__ not in {"missing_subscription_token", "user_subscription", "invalid_subscription_path"}:
            return handler

        async def feed(request: Request) -> Response:
            agent = request.headers.get("user-agent", "")
            happ = is_happ(agent)
            try:
                response = await handler(request)
            except Exception as error:
                if isinstance(error, HTTPException):
                    refusal = error
                elif not happ:
                    raise
                elif isinstance(error, RequestValidationError):
                    refusal = HTTPException(406)
                else:
                    logger.error("Happ feed failed (%s)", type(error).__name__)
                    refusal = HTTPException(503)
                fallback = await response_for_failure(
                    refusal,
                    client_accept=request.headers.get("accept", ""),
                    user_agent=agent,
                    accept_language=request.headers.get("accept-language", ""),
                )
                if fallback is None:
                    raise
                return fallback
            if happ:
                response.headers["sub-info-text"] = "0"
            return response

        return feed
