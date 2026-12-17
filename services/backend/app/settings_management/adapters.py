from sqlalchemy.ext.asyncio import AsyncSession

from app.db.crud.settings import get_settings_for_update, modify_settings
from app.models.settings import SettingsSchema
from app.nats.message import MessageTopic
from app.nats.router import router
from app.settings import refresh_caches

from .domain import SettingsPatch


class SqlSettingsRepository:
    def __init__(self, db: AsyncSession):
        self.db = db

    async def commit_patch(self, patch: SettingsPatch) -> dict:
        row = await get_settings_for_update(self.db)
        saved = await modify_settings(self.db, row, SettingsSchema.model_validate(patch.sections))
        return SettingsSchema.model_validate(saved).model_dump()


class CacheRefreshEffects:
    async def refresh_local(self) -> None:
        await refresh_caches()

    async def announce_refresh(self) -> None:
        await router.publish(MessageTopic.SETTING, {"action": "refresh"})
