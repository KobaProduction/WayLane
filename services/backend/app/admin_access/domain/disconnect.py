"""Disconnect decisions for administrator role protection and usage state."""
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
