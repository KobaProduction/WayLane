"""SQLAlchemy adapter: hold a single settings-row lock across revision check and write."""

from sqlalchemy.ext.asyncio import AsyncSession

from app.db.crud.settings import get_settings, get_settings_for_update
from app.models.settings import HWIDSettings, Subscription
from app.subscription.domain.access import (
    AccessSnapshot,
    SubscriptionAccessConflict,
    SubscriptionAccessUnavailable,
    resolve_update,
    versioned,
)


def _snapshot(row) -> AccessSnapshot:
    if row is None:
        raise SubscriptionAccessUnavailable
    config = Subscription.model_validate(row.subscription).model_dump(mode="json")
    hwid = HWIDSettings.model_validate(row.hwid or {}).model_dump(mode="json")
    return versioned(config, hwid)


class SqlAccessStore:
    def __init__(self, db: AsyncSession):
        self.db = db

    async def read(self) -> AccessSnapshot:
        return _snapshot(await get_settings(self.db))

    async def write(self, submitted: AccessSnapshot) -> tuple[AccessSnapshot, bool]:
        row = await get_settings_for_update(self.db)
        current = _snapshot(row)
        try:
            updated, changed = resolve_update(current, submitted)
        except SubscriptionAccessConflict:
            await self.db.rollback()
            raise
        if changed:
            row.subscription, row.hwid = updated.config, updated.hwid
            await self.db.commit()
        else:
            await self.db.rollback()
        return updated, changed
