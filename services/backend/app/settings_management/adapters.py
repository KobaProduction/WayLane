from sqlalchemy.ext.asyncio import AsyncSession

from app.db.crud.settings import get_settings, get_settings_for_update, modify_settings
from app.models.settings import General, SettingsSchema, Subscription
from app.nats.message import MessageTopic
from app.nats.router import router
from app.settings import refresh_caches

from .application import read_general_settings, write_general_settings
from .domain import SettingsPatch, preserve_webhook_secrets


class SqlSettingsRepository:
    def __init__(self, db: AsyncSession):
        self.db = db

    async def current_general_and_subscription(self) -> tuple[dict, dict]:
        current = await get_settings(self.db)
        general = General.model_validate(current.general)
        subscription = Subscription.model_validate(current.subscription)
        return general.model_dump(), subscription.model_dump()

    async def commit_patch(self, patch: SettingsPatch) -> dict:
        row = await get_settings_for_update(self.db)
        sections = patch.sections
        if (webhook := sections.get("webhook")) is not None:
            sections = {**sections, "webhook": preserve_webhook_secrets(row.webhook, webhook)}
        saved = await modify_settings(self.db, row, SettingsSchema.model_validate(sections))
        return SettingsSchema.model_validate(saved).model_dump()


class CacheRefreshEffects:
    async def refresh_local(self) -> None:
        await refresh_caches()

    async def announce_refresh(self) -> None:
        await router.publish(MessageTopic.SETTING, {"action": "refresh"})


async def load_settings_view(db: AsyncSession) -> SettingsSchema:
    return SettingsSchema.model_validate(await get_settings(db))


async def load_general_settings_view(db: AsyncSession) -> General:
    saved = await read_general_settings(SqlSettingsRepository(db))
    return General.model_validate(saved)


async def write_settings_view(db: AsyncSession, settings: SettingsSchema) -> tuple[SettingsSchema, bool]:
    sections = settings.model_dump(exclude_none=True)
    if settings.general is not None:
        sections["general"] = settings.general.model_dump(exclude_none=True, exclude_unset=True)
    result = await write_general_settings(SettingsPatch(sections), SqlSettingsRepository(db), CacheRefreshEffects())
    return SettingsSchema.model_validate(result.saved), result.refreshed
