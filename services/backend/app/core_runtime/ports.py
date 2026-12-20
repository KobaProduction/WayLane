from abc import ABC, abstractmethod
from typing import Protocol

from app.core_runtime.domain.protocol import ProxyProtocol
from app.core_runtime.domain.switch import SwitchStep


class AbstractCore(ABC):
    @abstractmethod
    def __init__(self, config: dict, exclude_inbound_tags: list[str], fallbacks_inbound_tags: list[str]) -> None:
        raise NotImplementedError

    @abstractmethod
    def to_str(self, **json_kwargs) -> str:
        raise NotImplementedError

    @property
    @abstractmethod
    def type(self) -> str:
        raise NotImplementedError

    @property
    @abstractmethod
    def inbounds_by_tag(self) -> dict:
        raise NotImplementedError

    @abstractmethod
    def to_json(self) -> dict:
        """Convert the core config to a JSON-serializable dictionary."""
        raise NotImplementedError

    @classmethod
    @abstractmethod
    def from_json(cls, data: dict) -> AbstractCore:
        """Reconstruct the core config from a dictionary."""
        raise NotImplementedError

    @property
    @abstractmethod
    def inbounds(self) -> list[str]:
        raise NotImplementedError

    @property
    @abstractmethod
    def protocols(self) -> frozenset[ProxyProtocol]:
        raise NotImplementedError


class SwitchStore(Protocol):
    step: SwitchStep

    async def save(self, phase: str) -> None: ...
    async def prepared(self) -> bool: ...
    async def stop(self) -> None: ...
    async def stop_status(self, removing: bool) -> str: ...
    async def install(self) -> None: ...
    async def target_status(self) -> str: ...
    async def selected(self) -> bool: ...
    async def apply_xray(self) -> None: ...
    async def prepare_blaze(self) -> None: ...
    async def confirm_blaze(self) -> None: ...
    async def verify_assignment(self) -> None: ...
    async def retire(self, engine: str) -> None: ...
    async def remove_failed(self) -> None: ...
    async def restore(self, mode: str) -> None: ...
    async def recovery_status(self) -> str: ...
    async def restore_config(self) -> None: ...
    async def fail(self) -> None: ...
