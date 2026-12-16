"""Operator orchestration for the unified subscription-access contract."""

import os

from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.crud.subscription_access import (
    SubscriptionAccessConflict,
    SubscriptionAccessUnavailable,
    read_access_snapshot,
    write_access_snapshot,
)
from app.models.subscription_access import SubscriptionAccessSnapshot
from app.nats.message import MessageTopic
from app.nats.router import router as message_router
from app.settings import refresh_caches
from app.subscription.device_webhook import validate_webhook_url


async def read_subscription_access(db: AsyncSession) -> SubscriptionAccessSnapshot:
    try:
        return await read_access_snapshot(db)
    except SubscriptionAccessUnavailable as error:
        raise HTTPException(503, "Subscription settings are not initialized") from error


async def update_subscription_access(
    db: AsyncSession, body: SubscriptionAccessSnapshot,
) -> SubscriptionAccessSnapshot:
    """Validate all subscription webhook destinations before the atomic commit."""
    settings = body.config
    policy = settings.response_policy
    groups = [settings.response_headers, *(client.response_headers for client in settings.rules)]
    groups.extend(rule.response_headers for rule in [*policy.rules, *policy.common.values()])
    groups.extend(rule.response_headers for client in settings.rules for rule in client.responses)
    if any(key.strip().lower() == "new-url" for headers in groups for key in headers):
        raise HTTPException(422, "new-url is generated for legacy subscription requests")
    devices = body.config.device_events
    commercial = body.config.commercial_access_webhook

    try:
        if devices.webhook_url:
            validate_webhook_url(
                devices.webhook_url,
                allow_private_network=devices.allow_private_network,
            )
        if commercial.webhook_url:
            validate_webhook_url(
                commercial.webhook_url,
                allow_private_network=commercial.allow_private_network,
            )
    except ValueError as error:
        raise HTTPException(422, str(error)) from error

    if devices.webhook_enabled and not devices.webhook_url:
        raise HTTPException(422, "Device webhook URL is required when delivery is enabled")
    if commercial.enabled and not commercial.webhook_url:
        raise HTTPException(422, "Commercial access webhook URL is required when the check is enabled")

    webhook_secret = os.getenv("WAYLANE_DEVICE_WEBHOOK_SECRET", "")
    if (devices.webhook_enabled or commercial.enabled) and len(webhook_secret) < 32:
        raise HTTPException(422, "The shared WayLane webhook signing secret is not configured")

    try:
        persisted, changed = await write_access_snapshot(db, body)
    except SubscriptionAccessUnavailable as error:
        raise HTTPException(503, "Subscription settings are not initialized") from error
    except SubscriptionAccessConflict as error:
        raise HTTPException(409, "Subscription access changed; reload before saving") from error

    if changed:
        await refresh_caches()
        await message_router.publish(MessageTopic.SETTING, {"action": "refresh"})
    return persisted
