from typing import Any, Protocol

from .domain import SettingsPatch


class SettingsRepository(Protocol):
    async def commit_patch(self, patch: SettingsPatch) -> dict[str, Any]: ...


class SettingsUpdateEffects(Protocol):
    async def refresh_local(self) -> None: ...

    async def announce_refresh(self) -> None: ...


class GeneralSettingsReader(Protocol):
    async def current_general_and_subscription(self) -> tuple[dict, dict]: ...
