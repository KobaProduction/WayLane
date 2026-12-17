"""Bounded HTTP transport for the provider's conditional commercial decision."""

import logging
import os
import time
from uuid import UUID

import httpx
from fastapi import HTTPException

from app.device_webhook_delivery.adapters.runtime import validate_webhook_url
from app.settings import subscription_settings
from app.subscription.domain.commercial_check import commercial_response, signed_commercial_body
from app.subscription.response_policy import Denial

logger = logging.getLogger(__name__)
_UNAVAILABLE = "External commercial access check unavailable"


def _unavailable() -> HTTPException:
    return HTTPException(503, _UNAVAILABLE, headers={"Cache-Control": "no-store"})


def _commercial_secret() -> str:
    secret = os.getenv("WAYLANE_DEVICE_WEBHOOK_SECRET", "")
    if len(secret) < 32:
        logger.error("External commercial access check is enabled without a signing secret")
        raise _unavailable()
    return secret


def _check_destination(url: str, *, allow_private_network: bool) -> None:
    try:
        validate_webhook_url(url, allow_private_network=allow_private_network)
    except ValueError as error:
        logger.error("Configured external commercial access webhook URL is invalid")
        raise _unavailable() from error


async def external_commercial_access_granted(subscription_uuid: UUID) -> bool:
    """Only HTTP 204 grants; HTTP 403 denies and every other result fails closed."""
    config = (await subscription_settings()).commercial_access_webhook
    if not config.enabled or not config.webhook_url:
        return False
    secret = _commercial_secret()
    _check_destination(config.webhook_url, allow_private_network=config.allow_private_network)
    timestamp = str(int(time.time()))
    body, signature = signed_commercial_body(subscription_uuid, secret, timestamp)
    status = await _commercial_status(config.webhook_url, float(config.timeout_seconds), timestamp, body, signature)
    decision = commercial_response(status)
    if decision is not None:
        return decision
    logger.warning("External commercial access webhook returned an unexpected status: %s", status)
    raise _unavailable()


async def _commercial_status(url: str, timeout: float, timestamp: str, body: bytes, signature: str) -> int:
    headers = {
        "Content-Type": "application/json", "Cache-Control": "no-store",
        "X-WayLane-Timestamp": timestamp, "X-WayLane-Access-Signature": signature,
    }
    try:
        async with httpx.AsyncClient(
            timeout=httpx.Timeout(timeout, connect=min(2.0, timeout)), follow_redirects=False, trust_env=False,
        ) as client, client.stream("POST", url, content=body, headers=headers) as response:
            return response.status_code
    except httpx.TimeoutException as error:
        raise Denial("webhook_timeout", _UNAVAILABLE, 503) from error
    except httpx.HTTPError as error:
        logger.warning("External commercial access webhook request failed: %s", type(error).__name__)
        raise _unavailable() from error
