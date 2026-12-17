"""Passkey authorization and account-status decisions without credential material."""
from collections.abc import Callable
from dataclasses import dataclass


class PasskeyAccessDenied(Exception):
    pass


class PasskeyLoginDenied(Exception):
    pass


class PasskeyOwnerNotFound(Exception):
    pass


class PasskeyNotFound(Exception):
    pass


@dataclass(frozen=True)
class PasskeyAccount:
    id: int
    enabled: bool


def authorize_target(
    actor_id: int | None, target_id: int, *, enforce_other: Callable[[], None], self_only: bool = False
) -> None:
    if actor_id != target_id:
        enforce_other()
        if self_only:
            raise PasskeyAccessDenied("You can only register passkeys for your own account")


def require_passkey_account(account: PasskeyAccount | None) -> PasskeyAccount:
    if account is None or not account.enabled:
        raise PasskeyLoginDenied("Incorrect username or passkey")
    return account
