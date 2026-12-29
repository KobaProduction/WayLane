from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Settings
from app.models.settings import SettingsSchema


async def get_settings(db: AsyncSession) -> Settings:
    """
    Retrieves the Settings.

    Args:
        db (AsyncSession): Database session.

    Returns:
        Settings: Settings information.
    """
    return (await db.execute(select(Settings))).scalar_one_or_none()


async def get_settings_for_update(db: AsyncSession) -> Settings | None:
    return (await db.execute(
        select(Settings).with_for_update().execution_options(populate_existing=True)
    )).scalar_one_or_none()


async def modify_settings(db: AsyncSession, db_setting: Settings, modify: SettingsSchema) -> Settings:
    settings_data = modify.model_dump(exclude_none=True)

    if modify.general is not None:
        # Preserve fields omitted from a partial update.
        patch = modify.general.model_dump(exclude_none=True, exclude_unset=True)
        settings_data["general"] = {**(db_setting.general or {}), **patch}

    for key, value in settings_data.items():
        setattr(db_setting, key, value)

    await db.commit()
    await db.refresh(db_setting)
    return db_setting
