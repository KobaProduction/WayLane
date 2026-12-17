"""Administrator visibility, selection and usage rules for batch operations."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime

from app.admin_access.domain.accounts import AccountActor, AccountDenied, AccountIdentity, require_visible


class AccountsMissing(Exception):
    pass


@dataclass(frozen=True)
class AccountSummary:
    identity: AccountIdentity
    username: str
    status: str

    @property
    def id(self) -> int:
        return self.identity.id


@dataclass(frozen=True)
class UsageRange:
    start: datetime
    end: datetime
    period: str
    node_id: int | None
    group_by_node: bool

    def own_account_only(self) -> UsageRange:
        return UsageRange(self.start, self.end, self.period, None, False)


def verify_selection(ids: list[int], rows: list[AccountSummary], actor: AccountActor) -> None:
    if set(ids) - {row.id for row in rows}:
        raise AccountsMissing("Admin not found")
    for row in rows:
        require_visible(actor, row.identity)


def enabled_changes(rows: list[AccountSummary], username: str, *, is_disabled: bool) -> list[int]:
    if is_disabled and any(row.username == username for row in rows):
        raise AccountDenied("You're not allowed to disable your own account.")
    status = "disabled" if is_disabled else "active"
    return [row.id for row in rows if row.status != status]
