"""Composition and boundary mapping for the HTTP subscription-access operations."""

import os

from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.crud.subscription_access import SqlAccessStore
from app.device_webhook_delivery.adapters.runtime import validate_webhook_url
from app.models.subscription_access import SubscriptionAccessSnapshot
from app.nats.message import MessageTopic
from app.nats.router import router as message_router
from app.settings import refresh_caches
from app.subscription.application.access import AccessService
from app.subscription.domain.access import (
    AccessSnapshot,
    InvalidAccessConfiguration,
    SubscriptionAccessConflict,
    SubscriptionAccessUnavailable,
)


async def _refresh() -> None:
    await refresh_caches()
    await message_router.publish(MessageTopic.SETTING, {"action": "refresh"})


def _service(db: AsyncSession) -> AccessService:
    return AccessService(
        SqlAccessStore(db), lambda url, private: validate_webhook_url(url, allow_private_network=private),
        lambda: len(os.getenv("WAYLANE_DEVICE_WEBHOOK_SECRET", "")) >= 32, _refresh,
    )


def _response(value: AccessSnapshot) -> SubscriptionAccessSnapshot:
    return SubscriptionAccessSnapshot.model_validate({"etag": value.etag, "config": value.config, "hwid": value.hwid})


async def read_subscription_access(db: AsyncSession) -> SubscriptionAccessSnapshot:
    try:
        return _response(await _service(db).read())
    except SubscriptionAccessUnavailable as error:
        raise HTTPException(503, "Subscription settings are not initialized") from error


async def update_subscription_access(db: AsyncSession, body: SubscriptionAccessSnapshot) -> SubscriptionAccessSnapshot:
    submitted = AccessSnapshot(body.etag, body.config.model_dump(mode="json"),
                               body.hwid.model_dump(mode="json") if body.hwid is not None else None)
    try:
        return _response(await _service(db).save(submitted))
    except InvalidAccessConfiguration as error:
        raise HTTPException(422, str(error)) from error
    except SubscriptionAccessUnavailable as error:
        raise HTTPException(503, "Subscription settings are not initialized") from error
    except SubscriptionAccessConflict as error:
        raise HTTPException(409, "Subscription access changed; reload before saving") from error
