from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.base import begin_immediate_if_sqlite
from app.db.models import Settings, node_agent_xray_usage_cursors, node_agent_blazecore_usage
from app.models.settings import SettingsSchema, TrafficAccountingSettings


async def get_settings(db: AsyncSession) -> Settings:
    """
    Retrieves the Settings.

    Args:
        db (AsyncSession): Database session.

    Returns:
        Settings: Settings information.
    """
    return (await db.execute(select(Settings))).scalar_one_or_none()


# Private member of the existing general JSON document. The general API does
# not expose or accept this key; traffic accounting has its own typed endpoint.
_TRAFFIC_ACCOUNTING_KEY = "xray_usage_billing_enabled"
_BLAZE_ACCOUNTING_KEY = "blazecore_usage_billing_enabled"


async def get_settings_for_update(db: AsyncSession) -> Settings | None:
    await begin_immediate_if_sqlite(db)
    return (await db.execute(
        select(Settings).with_for_update().execution_options(populate_existing=True)
    )).scalar_one_or_none()


async def read_traffic_accounting(db: AsyncSession, *, lock: bool = False) -> TrafficAccountingSettings:
    # Billing transactions take a shared row lock before any subscription/node
    # locks. The exclusive settings write cannot cross an accounting commit.
    stmt = select(Settings.general)
    if lock:
        stmt = stmt.with_for_update(read=True)
    general = (await db.execute(stmt)).scalar_one_or_none()
    return TrafficAccountingSettings(enabled=(general or {}).get(_TRAFFIC_ACCOUNTING_KEY) is True)


async def write_traffic_accounting(db: AsyncSession, settings: TrafficAccountingSettings) -> TrafficAccountingSettings | None:
    row = await get_settings_for_update(db)
    if row is None:
        return None
    general = dict(row.general or {})
    old_enabled = general.get(_TRAFFIC_ACCOUNTING_KEY) is True
    if old_enabled != settings.enabled:
        # Even an offline Node that misses the entire disabled interval must
        # start from a fresh baseline. Preserve observations and billed usage.
        await db.execute(update(node_agent_xray_usage_cursors).where(
            node_agent_xray_usage_cursors.c.billing_ready.is_(True)
        ).values(billing_ready=False))
    general[_TRAFFIC_ACCOUNTING_KEY] = settings.enabled
    row.general = general
    await db.commit()
    return settings


async def read_blazecore_traffic_accounting(db: AsyncSession, *, lock: bool = False) -> TrafficAccountingSettings:
    stmt = select(Settings.general)
    if lock:
        stmt = stmt.with_for_update(read=True)
    general = (await db.execute(stmt)).scalar_one_or_none()
    return TrafficAccountingSettings(enabled=(general or {}).get(_BLAZE_ACCOUNTING_KEY) is True)


async def write_blazecore_traffic_accounting(db: AsyncSession, settings: TrafficAccountingSettings) -> TrafficAccountingSettings | None:
    row = await get_settings_for_update(db)
    if row is None:
        return None
    general = dict(row.general or {})
    if (general.get(_BLAZE_ACCOUNTING_KEY) is True) != settings.enabled:
        # A first sample after either transition establishes a new baseline.
        await db.execute(update(node_agent_blazecore_usage).where(
            node_agent_blazecore_usage.c.billing_ready.is_(True)).values(billing_ready=False))
    general[_BLAZE_ACCOUNTING_KEY] = settings.enabled
    row.general = general
    await db.commit()
    return settings


async def modify_settings(db: AsyncSession, db_setting: Settings, modify: SettingsSchema) -> Settings:
    settings_data = modify.model_dump(exclude_none=True)

    if "general" in settings_data:
        # An unrelated/stale general form must never change this setting.
        settings_data["general"][_TRAFFIC_ACCOUNTING_KEY] = (db_setting.general or {}).get(_TRAFFIC_ACCOUNTING_KEY) is True
        settings_data["general"][_BLAZE_ACCOUNTING_KEY] = (db_setting.general or {}).get(_BLAZE_ACCOUNTING_KEY) is True

    for key, value in settings_data.items():
        setattr(db_setting, key, value)

    await db.commit()
    await db.refresh(db_setting)
    return db_setting
