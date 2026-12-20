"""Bounded HTTP transport for the provider's conditional commercial decision."""

import logging
import time
from uuid import UUID

import httpx
from fastapi import HTTPException

from app.subscription.adapters.owner_settings import (
    SigningKeyUnavailable,
    config_of,
    owner_settings,
    signing_secret,
)
from app.subscription.adapters.webhook_http import webhook_status
from app.subscription.domain.commercial_check import commercial_response, signed_commercial_body
from app.subscription.response_policy import Denial

logger = logging.getLogger(__name__)
_UNAVAILABLE = "External commercial access check unavailable"


def _unavailable() -> HTTPException:
    return HTTPException(503, _UNAVAILABLE, headers={"Cache-Control": "no-store"})


async def external_commercial_access_granted(db, admin_id: int, subscription_uuid: UUID) -> bool:
    """Only HTTP 204 grants; HTTP 403 denies and every other result fails closed."""
    row = await owner_settings(db, admin_id)
    config = config_of(row).commercial_access_webhook
    if not config.enabled or not config.webhook_url:
        return False
    try:
        secret = signing_secret(row)
    except SigningKeyUnavailable as error:
        raise _unavailable() from error
    timestamp = str(int(time.time()))
    body, signature = signed_commercial_body(subscription_uuid, secret, timestamp)
    status = await _commercial_status(config, timestamp, body, signature)
    decision = commercial_response(status)
    if decision is not None:
        return decision
    logger.warning("External commercial access webhook returned an unexpected status: %s", status)
    raise _unavailable()


async def _commercial_status(config, timestamp: str, body: bytes, signature: str) -> int:
    headers = {
        "Content-Type": "application/json", "Cache-Control": "no-store",
        "X-WayLane-Timestamp": timestamp, "X-WayLane-Access-Signature": signature,
    }
    try:
        return await webhook_status(config.webhook_url, config.allow_private_network, config.timeout_seconds, body, headers)
    except httpx.TimeoutException as error:
        raise Denial("webhook_timeout", _UNAVAILABLE, 503) from error
    except (httpx.HTTPError, ValueError) as error:
        logger.warning("External commercial access webhook request failed: %s", type(error).__name__)
        raise _unavailable() from error
