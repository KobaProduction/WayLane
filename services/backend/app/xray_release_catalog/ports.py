from typing import Protocol

from .domain import Entry


class OfficialSourceUnavailable(RuntimeError):
    """Official release metadata could not be retrieved."""


class OfficialReleaseSource(Protocol):
    async def entries(self) -> tuple[Entry, ...]: ...
