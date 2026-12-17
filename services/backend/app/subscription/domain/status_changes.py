"""Policy for an explicit bulk account status change, independent of persistence."""

from dataclasses import dataclass
from datetime import datetime
from uuid import UUID

from app.subscription.domain.account import enabled_status


class CorePolicyRequired(Exception):
    pass


def require_policy_authority(*, managed: bool, core_policy: bool) -> None:
    if managed and not core_policy:
        raise CorePolicyRequired


@dataclass(frozen=True)
class AccountState:
    uuid: UUID | None
    status: str
    managed: bool
    expires: datetime | None
    quota: int | None
    used: int
    hold_seconds: int | None


@dataclass(frozen=True)
class StatusChange:
    uuid: UUID
    previous: str
    target: str


def planned_status(row: AccountState, *, disabled: bool, now: datetime) -> StatusChange | None:
    if row.uuid is None:
        return None
    target = "disabled" if disabled else enabled_status(
        now=now, expires=row.expires, quota=row.quota, used=row.used, hold_seconds=row.hold_seconds,
    )
    return StatusChange(row.uuid, row.status, target) if row.status != target else None
