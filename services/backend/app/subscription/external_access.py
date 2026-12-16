"""Conditional signed commercial access check for locally denied subscriptions.

WayLane evaluates its committed entitlement first. Only a local commercial
denial may trigger this configured webhook; an external allow is request-scoped
and never mutates or caches provider state.
"""

import hashlib
import hmac
import json
import logging
import os
import time
from uuid import UUID

import httpx
from fastapi import HTTPException

from app.settings import subscription_settings
from app.subscription.device_webhook import validate_webhook_url
from app.subscription.response_policy import Denial

logger = logging.getLogger(__name__)

_PURPOSE = b"intens:waylane:subscription-access:v1\n"


async def external_commercial_access_granted(subscription_uuid: UUID) -> bool:
    """Return True only for a signed Core 204; every other result grants nothing."""
    config = (await subscription_settings()).commercial_access_webhook
    if not config.enabled or not config.webhook_url:
        return False

    secret = os.getenv("WAYLANE_DEVICE_WEBHOOK_SECRET", "")
    if len(secret) < 32:
        logger.error("External commercial access check is enabled without a signing secret")
        raise HTTPException(
            status_code=503,
            detail="External commercial access check unavailable",
            headers={"Cache-Control": "no-store"},
        )

    try:
        validate_webhook_url(
            config.webhook_url,
            allow_private_network=config.allow_private_network,
        )
    except ValueError as error:
        logger.error("Configured external commercial access webhook URL is invalid")
        raise HTTPException(
            status_code=503,
            detail="External commercial access check unavailable",
            headers={"Cache-Control": "no-store"},
        ) from error

    body = json.dumps(
        {"subscription_uuid": str(subscription_uuid)},
        separators=(",", ":"),
        ensure_ascii=False,
    ).encode("utf-8")
    timestamp = str(int(time.time()))
    signed = _PURPOSE + timestamp.encode("ascii") + b"\n" + body
    signature = "sha256=" + hmac.new(secret.encode("utf-8"), signed, hashlib.sha256).hexdigest()

    timeout = float(config.timeout_seconds)
    try:
        async with httpx.AsyncClient(
            timeout=httpx.Timeout(timeout, connect=min(2.0, timeout)),
            follow_redirects=False,
            trust_env=False,
        ) as client, client.stream(
            "POST",
            config.webhook_url,
            content=body,
            headers={
                "Content-Type": "application/json",
                "Cache-Control": "no-store",
                "X-WayLane-Timestamp": timestamp,
                "X-WayLane-Access-Signature": signature,
            },
        ) as response:
            response_status = response.status_code
    except httpx.TimeoutException as error:
        raise Denial("webhook_timeout", "External commercial access check unavailable", 503) from error
    except httpx.HTTPError as error:
        logger.warning("External commercial access webhook request failed: %s", type(error).__name__)
        raise HTTPException(
            status_code=503,
            detail="External commercial access check unavailable",
            headers={"Cache-Control": "no-store"},
        ) from error

    if response_status == 204:
        return True
    if response_status == 403:
        return False

    logger.warning(
        "External commercial access webhook returned an unexpected status: %s",
        response_status,
    )
    raise HTTPException(
        status_code=503,
        detail="External commercial access check unavailable",
        headers={"Cache-Control": "no-store"},
    )
