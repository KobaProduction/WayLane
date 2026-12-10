"""Framework-independent saved Core document invariants."""

from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True)
class SavedConfigSummary:
    id: str
    name: str
    revision: int
    native_summary: dict[str, Any]


def configuration_name(value: str) -> str:
    name = value.strip()
    if not name or len(name) > 128 or any(ord(char) < 32 for char in name):
        raise ValueError("Configuration name must be 1–128 printable characters")
    return name
