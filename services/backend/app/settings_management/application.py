from typing import Any

from .domain import SettingsPatch, settings_with_subscription_variables, validate_general_patch
from .ports import AccountingOptInStore, SettingsRepository, SettingsUpdateEffects


async def write_general_settings(
    patch: SettingsPatch, repository: SettingsRepository, effects: SettingsUpdateEffects
) -> dict[str, Any]:
    validate_general_patch(patch)
    saved = settings_with_subscription_variables(await repository.commit_patch(patch))
    await effects.refresh_local()
    await effects.announce_refresh()
    return saved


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
