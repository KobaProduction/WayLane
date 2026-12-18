"""SDK-independent types for the small, explicitly registered MCP tool surfaces."""

from collections.abc import Awaitable, Callable
from dataclasses import dataclass

from pydantic import BaseModel

from ..domain.access import Principal


@dataclass(frozen=True)
class ToolSpec[Arguments: BaseModel]:
    name: str
    description: str
    arguments: type[Arguments]
    invoke: Callable[[Principal, Arguments], Awaitable[BaseModel | dict]]
    capabilities: tuple[tuple[str, str], ...]
    read_only: bool = True

    def visible_to(self, principal: Principal) -> bool:
        return bool(self.capabilities) and all(
            principal.resource_keys(action, resource) for action, resource in self.capabilities
        )
