"""Atomic subscription-access configuration on the existing settings row."""

import hashlib
import json

from sqlalchemy.ext.asyncio import AsyncSession

from app.db.crud.settings import get_settings, get_settings_for_update
from app.models.settings import HWIDSettings, Subscription
from app.models.subscription_access import SubscriptionAccessSnapshot


class SubscriptionAccessConflict(Exception):
    """The submitted settings document is stale."""


class SubscriptionAccessUnavailable(Exception):
    """The subscription settings row is missing."""


def snapshot(settings: Subscription, hwid: HWIDSettings) -> SubscriptionAccessSnapshot:
    encoded = json.dumps(
        [settings.model_dump(mode="json"), hwid.model_dump(mode="json")],
        sort_keys=True,
        ensure_ascii=False,
        separators=(",", ":"),
    ).encode("utf-8")
    return SubscriptionAccessSnapshot(
        etag="sha256:" + hashlib.sha256(encoded).hexdigest(),
        config=settings,
        hwid=hwid,
    )


async def read_access_snapshot(db: AsyncSession) -> SubscriptionAccessSnapshot:
    settings_row = await get_settings(db)
    if settings_row is None:
        raise SubscriptionAccessUnavailable
    return snapshot(
        Subscription.model_validate(settings_row.subscription), HWIDSettings.model_validate(settings_row.hwid or {})
    )


async def write_access_snapshot(
    db: AsyncSession,
    submitted: SubscriptionAccessSnapshot,
) -> tuple[SubscriptionAccessSnapshot, bool]:
    """One row lock and one write; no duplicated policy or webhook state."""
    row = await get_settings_for_update(db)
    if row is None:
        raise SubscriptionAccessUnavailable
    current = snapshot(Subscription.model_validate(row.subscription), HWIDSettings.model_validate(row.hwid or {}))
    if submitted.etag != current.etag:
        await db.rollback()
        raise SubscriptionAccessConflict
    hwid = submitted.hwid or current.hwid
    if submitted.config == current.config and hwid == current.hwid:
        await db.rollback()
        return current, False
    row.hwid = hwid.model_dump(mode="json")
    row.subscription = submitted.config.model_dump(mode="json")
    await db.commit()
    return snapshot(submitted.config, hwid), True
