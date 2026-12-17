"""Untrusted invalidation hints and deterministic inbound projection rules."""

from collections.abc import Iterable
from typing import Protocol


class ParsedCore(Protocol):
    @property
    def inbounds_by_tag(self) -> dict: ...


def project_core_inbounds(cores: Iterable[ParsedCore]) -> dict:
    """Later cores retain the existing tie-break for duplicate inbound names."""
    return {tag: inbound for core in cores for tag, inbound in core.inbounds_by_tag.items()}


def message_core_id(data: dict) -> int | None:
    action = data.get("action")
    payload = data.get("core")
    if action == "update" and isinstance(payload, dict):
        value = payload.get("id")
    elif action == "remove":
        value = data.get("core_id")
    else:
        return None
    if isinstance(value, str) and len(value) <= 19 and value.isascii() and value.isdecimal():
        value = int(value)
    if type(value) is int and 0 < value < 2**63:
        return value
    return None
