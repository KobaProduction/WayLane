"""Inputs and decisions for administrator API keys; never raw credentials or ORM rows."""
from dataclasses import dataclass
from datetime import datetime
from enum import Enum

from app.admin_access.domain.grants import require_grant_ceiling


class Kind(Enum):
    MISSING = "missing"
    DENIED = "denied"
    CONFLICT = "conflict"
    INVALID = "invalid"


class KeyFailure(Exception):
    def __init__(self, kind: Kind, message: str):
        super().__init__(message)
        self.kind = kind


CUSTOM_INHERIT_DENIED = "An API key with custom permissions cannot create, change or rotate inheriting keys"


@dataclass(frozen=True)
class Actor:
    id: int | None
    owner: bool
    custom_key_id: int | None
    ceiling: dict

    def grant(self, requested: dict) -> None:
        try:
            require_grant_ceiling(requested, self.ceiling, owner=self.owner)
        except ValueError as exc:
            raise KeyFailure(Kind.DENIED, str(exc)) from exc

    def own(self, admin_id: int) -> None:
        if not self.owner and self.id != admin_id:
            raise KeyFailure(Kind.DENIED, "Permission denied")

    def assign(self, current: int, target: int) -> None:
        if target != current and not self.owner:
            raise KeyFailure(Kind.DENIED, "Only the owner can assign API keys to another admin")

    def allow_inherit(self, inherit: bool) -> None:
        if inherit and self.custom_key_id is not None:
            raise KeyFailure(Kind.DENIED, CUSTOM_INHERIT_DENIED)


@dataclass(frozen=True)
class Key:
    id: int
    admin_id: int
    name: str
    inherit: bool


@dataclass(frozen=True)
class NewKey:
    name: str
    note: str | None
    admin_id: int | None
    inherit: bool
    permissions: dict
    expires: datetime | None


def update_fields(fields: dict, inherit: bool) -> dict:
    update = dict(fields)
    if update.get("admin_id") is None:
        update.pop("admin_id", None)
    if update.get("permissions") is None:
        update.pop("permissions", None)
    if inherit:
        update["permissions"] = {}
    return update
