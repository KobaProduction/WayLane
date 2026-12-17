"""Policy facts detached from mutable ORM rows and HTTP response models."""
from dataclasses import dataclass
from enum import Enum


class Failure(Enum):
    MISSING = "missing"
    PROTECTED = "protected"
    CONFLICT = "conflict"


class RoleFailure(Exception):
    def __init__(self, kind: Failure, detail: str):
        super().__init__(detail)
        self.kind = kind


@dataclass(frozen=True)
class Policy:
    limited: bool
    disabled: bool

    def changed(self, newer: Policy) -> tuple[str, ...]:
        return tuple(name for name in ("limited", "disabled") if getattr(self, name) != getattr(newer, name))


@dataclass(frozen=True)
class Role:
    id: int
    name: str
    owner: bool
    builtin: bool
    disconnect: Policy

    def allow_update(self) -> None:
        if self.owner:
            raise RoleFailure(Failure.PROTECTED, f"Cannot modify owner role '{self.name}'")

    def allow_delete(self) -> None:
        if self.builtin:
            raise RoleFailure(Failure.PROTECTED, f"Cannot delete built-in role '{self.name}'")

    def require_unassigned(self, count: int) -> None:
        if count:
            raise RoleFailure(Failure.CONFLICT, f"Cannot delete role '{self.name}': {count} admin(s) are assigned to it")
