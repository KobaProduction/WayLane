import logging
from dataclasses import dataclass
from typing import Any

from .domain import (
    SettingsPatch,
    general_with_subscription_variables,
    settings_with_subscription_variables,
    validate_general_patch,
)
from .ports import AccountingOptInStore, GeneralSettingsReader, SettingsRepository, SettingsUpdateEffects

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class SettingsWriteResult:
    saved: dict[str, Any]
    refreshed: bool


async def write_general_settings(
    patch: SettingsPatch, repository: SettingsRepository, effects: SettingsUpdateEffects
) -> SettingsWriteResult:
    validate_general_patch(patch)
    saved = settings_with_subscription_variables(await repository.commit_patch(patch))
    try:
        await effects.refresh_local()
        await effects.announce_refresh()
    except Exception as error:
        # A retry cannot undo the now-durable write. Never emit settings values.
        logger.warning("Settings saved; refresh unconfirmed (%s)", type(error).__name__)
        return SettingsWriteResult(saved, False)
    return SettingsWriteResult(saved, True)


async def set_accounting_opt_in(enabled: bool, store: AccountingOptInStore) -> bool | None:
    current = await store.lock_enabled()
    if current is None:
        return None
    if current != enabled:
        # Either transition invalidates the previously observed baseline.
        await store.clear_runtime_baselines()
    store.stage_enabled(enabled)
    await store.commit()
    return enabled


async def read_general_settings(reader: GeneralSettingsReader) -> dict[str, Any]:
    general, subscription = await reader.current_general_and_subscription()
    return general_with_subscription_variables(general, subscription)
