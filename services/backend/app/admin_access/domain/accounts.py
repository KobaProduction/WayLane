"""Decisions for administrator accounts; credentials and ORM objects stay outside."""
from dataclasses import dataclass


class AccountDenied(Exception):
    pass


class DuplicateAccount(Exception):
    pass


class CoreOwnedSubscriptions(Exception):
    pass


@dataclass(frozen=True)
class AccountIdentity:
    id: int
    role_id: int

    @property
    def owner(self) -> bool:
        return self.role_id == 1


@dataclass(frozen=True)
class AccountActor:
    id: int | None
    owner: bool


@dataclass(frozen=True)
class AccountEdit:
    role_id: int | None
    status: str | None


def require_visible(actor: AccountActor, target: AccountIdentity) -> None:
    if target.owner and not actor.owner:
        raise AccountDenied("Owner account is not accessible.")


def require_creatable(role_id: int) -> None:
    if role_id == 1:
        raise AccountDenied("Owner role cannot be assigned via this endpoint. Use the setup flow.")


def require_editable(actor: AccountActor, target: AccountIdentity, edit: AccountEdit) -> None:
    is_self = actor.id is not None and actor.id == target.id
    if target.owner and not is_self:
        raise AccountDenied("Owner cannot be modified via this endpoint. Use the setup flow.")
    if edit.role_id == 1 and not (target.owner and is_self):
        require_creatable(edit.role_id)
    changed_role = edit.role_id is not None and edit.role_id != target.role_id
    if target.owner and changed_role:
        raise AccountDenied("Owner role cannot be changed via this endpoint. Use the setup flow.")
    if not actor.owner and is_self and changed_role:
        raise AccountDenied("You're not allowed to change your own role.")
    if not actor.owner and is_self and edit.status == "disabled":
        raise AccountDenied("You're not allowed to disable your own account.")


def require_removable(target: AccountIdentity) -> None:
    if target.owner:
        raise AccountDenied("Owner cannot be deleted via this endpoint. Use the setup flow.")
