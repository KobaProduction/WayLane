from sqlalchemy import Table, delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.base import begin_immediate_if_sqlite
from app.db.models import (
    Settings,
    node_agent_blazecore_scope_cursors,
    node_agent_blazecore_usage,
    node_agent_xray_usage_cursors,
)
from app.models.settings import SettingsSchema, TrafficAccountingSettings
from app.settings_management.application import set_accounting_opt_in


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
    return TrafficAccountingSettings(enabled=general is not None and general.get(_TRAFFIC_ACCOUNTING_KEY, True) is True)


class _SqlAccountingOptIn:
    def __init__(self, db: AsyncSession, key: str, cursors: Table) -> None:
        self.db = db
        self.key = key
        self.cursors = cursors
        self.row: Settings | None = None
        self.general: dict = {}

    async def lock_enabled(self) -> bool | None:
        self.row = await get_settings_for_update(self.db)
        if self.row is None:
            return None
        self.general = dict(self.row.general or {})
        return self.general.get(self.key, True) is True

    async def clear_runtime_baselines(self) -> None:
        if self.key == _BLAZE_ACCOUNTING_KEY:
            await self.db.execute(delete(node_agent_blazecore_scope_cursors))
        # Preserve observed/billed counters, even for an offline Node missing
        # an entire disabled interval. Only its first sample must be re-based.
        await self.db.execute(update(self.cursors).where(
            self.cursors.c.billing_ready.is_(True)
        ).values(billing_ready=False))

    def stage_enabled(self, enabled: bool) -> None:
        assert self.row is not None
        self.general[self.key] = enabled
        self.row.general = self.general

    async def commit(self) -> None:
        await self.db.commit()


async def write_traffic_accounting(db: AsyncSession, settings: TrafficAccountingSettings) -> TrafficAccountingSettings | None:
    result = await set_accounting_opt_in(
        settings.enabled, _SqlAccountingOptIn(db, _TRAFFIC_ACCOUNTING_KEY, node_agent_xray_usage_cursors)
    )
    return settings if result is not None else None


async def read_blazecore_traffic_accounting(db: AsyncSession, *, lock: bool = False) -> TrafficAccountingSettings:
    stmt = select(Settings.general)
    if lock:
        stmt = stmt.with_for_update(read=True)
    general = (await db.execute(stmt)).scalar_one_or_none()
    return TrafficAccountingSettings(enabled=general is not None and general.get(_BLAZE_ACCOUNTING_KEY, True) is True)


async def write_blazecore_traffic_accounting(db: AsyncSession, settings: TrafficAccountingSettings) -> TrafficAccountingSettings | None:
    result = await set_accounting_opt_in(
        settings.enabled, _SqlAccountingOptIn(db, _BLAZE_ACCOUNTING_KEY, node_agent_blazecore_usage)
    )
    return settings if result is not None else None


async def modify_settings(db: AsyncSession, db_setting: Settings, modify: SettingsSchema) -> Settings:
    settings_data = modify.model_dump(exclude_none=True)

    if modify.general is not None:
        # Only send/merge fields the caller actually supplied, while the
        # settings row is locked. Defaults and separately owned billing flags
        # must not overwrite independently stored settings.
        patch = modify.general.model_dump(exclude_none=True, exclude_unset=True)
        settings_data["general"] = {**(db_setting.general or {}), **patch}

    for key, value in settings_data.items():
        setattr(db_setting, key, value)

    await db.commit()
    await db.refresh(db_setting)
    return db_setting
