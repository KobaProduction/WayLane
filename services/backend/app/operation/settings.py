from sqlalchemy.ext.asyncio import AsyncSession

from app.db.crud.settings import get_settings
from app.db.models import Settings
from app.models.settings import General, SettingsSchema, Subscription
from app.settings_management.adapters import CacheRefreshEffects, SqlSettingsRepository
from app.settings_management.application import write_general_settings
from app.settings_management.domain import SettingsPatch, general_with_subscription_variables

from . import BaseOperation


class SettingsOperation(BaseOperation):
    async def get_settings(self, db: AsyncSession) -> Settings:
        return await get_settings(db)

    async def modify_settings(self, db: AsyncSession, modify: SettingsSchema) -> SettingsSchema:
        saved = await write_general_settings(
            SettingsPatch(modify.model_dump(exclude_none=True)), SqlSettingsRepository(db), CacheRefreshEffects()
        )
        return SettingsSchema.model_validate(saved)

    async def get_general_settings(self, db: AsyncSession) -> General:
        settings = await self.get_settings(db)
        general = General.model_validate(settings.general)
        subscription = Subscription.model_validate(settings.subscription)
        projected = general_with_subscription_variables(general.model_dump(), subscription.model_dump())
        return General.model_validate(projected)
