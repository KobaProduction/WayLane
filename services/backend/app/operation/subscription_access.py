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
    """Validate device endpoints and publish only after an atomic commit."""
    devices = body.config.devices
    try:
        for url in (devices.webhook_url, devices.device_check_url):
            if url:
                validate_webhook_url(url)
    except ValueError as error:
        raise HTTPException(422, str(error)) from error
    if devices.webhook_enabled and not devices.webhook_url:
        raise HTTPException(422, "Device webhook URL is required when delivery is enabled")
    if devices.webhook_enabled and len(os.getenv("WAYLANE_DEVICE_WEBHOOK_SECRET", "")) < 32:
        raise HTTPException(422, "Backend device webhook secret is not configured")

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
