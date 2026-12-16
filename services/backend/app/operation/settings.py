from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.crud.settings import get_settings, get_settings_for_update, modify_settings
from app.db.models import Settings
from app.models.settings import General, SettingsSchema, Subscription
from app.nats.message import MessageTopic
from app.nats.router import router
from app.settings import refresh_caches

from . import BaseOperation


class SettingsOperation(BaseOperation):
    async def get_settings(self, db: AsyncSession) -> Settings:
        return await get_settings(db)

    async def modify_settings(self, db: AsyncSession, modify: SettingsSchema) -> SettingsSchema:
        # Subscription access has one authoritative write endpoint; the generic
        # settings route must not bypass its optimistic locking.
        if modify.hwid is not None or modify.subscription is not None or (modify.general and modify.general.custom_variables is not None):
            raise HTTPException(410, "Use PUT /api/subscription-access for subscription configuration")
        db_settings = await get_settings_for_update(db)

        db_settings = await modify_settings(db, db_settings, modify)
        new_settings = SettingsSchema.model_validate(db_settings)
        if new_settings.general and new_settings.subscription:
            new_settings.general.custom_variables = new_settings.subscription.custom_variables

        await refresh_caches()
        # Publish settings update via NATS (all workers will refresh their caches)
        await router.publish(MessageTopic.SETTING, {"action": "refresh"})

        return new_settings

    async def get_general_settings(self, db: AsyncSession):
        settings = await self.get_settings(db)
        general = General.model_validate(settings.general)
        subscription = Subscription.model_validate(settings.subscription)
        return general.model_copy(update={"custom_variables": subscription.custom_variables})
