"""Disconnect decisions for administrator role protection and usage state."""
from collections.abc import Sequence
from dataclasses import dataclass


@dataclass(frozen=True)
class DisconnectRules:
    limited: bool
    disabled: bool

    def blocks(self, status: str) -> bool:
        if status == "limited":
            return self.limited
        if status == "disabled":
            return self.disabled
        return False

    def buckets(self, selected: Sequence[str]) -> tuple[list[str], list[str]]:
        blocked, allowed = [], []
        for status in ("limited", "disabled"):
            if status in selected:
                (blocked if self.blocks(status) else allowed).append(status)
        return blocked, allowed
