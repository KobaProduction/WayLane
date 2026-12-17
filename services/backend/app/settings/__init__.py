from aiocache import cached

from app.db import GetDB
from app.db.crud.settings import get_settings
from app.models import settings
from app.subscription.adapters.config_cache import clear_sub_config_cache


async def _read_settings_section(section: str, model):
    async with GetDB() as db:
        db_settings = await get_settings(db)
    return model.model_validate(getattr(db_settings, section))


@cached()
async def webhook_settings() -> settings.Webhook:
    return await _read_settings_section("webhook", settings.Webhook)


@cached()
async def notification_enable() -> settings.NotificationEnable:
    return await _read_settings_section("notification_enable", settings.NotificationEnable)


@cached()
async def subscription_settings() -> settings.Subscription:
    return await _read_settings_section("subscription", settings.Subscription)


@cached()
async def hwid_settings() -> settings.HWIDSettings:
    return await _read_settings_section("hwid", settings.HWIDSettings)


@cached()
async def general_settings() -> settings.General:
    return await _read_settings_section("general", settings.General)


async def refresh_caches() -> None:
    await webhook_settings.cache.clear()
    await notification_enable.cache.clear()
    await subscription_settings.cache.clear()
    await hwid_settings.cache.clear()
    await general_settings.cache.clear()
    clear_sub_config_cache()


async def handle_settings_message(_: dict):
    """Handle settings update message from NATS router."""
    await refresh_caches()
