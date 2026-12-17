"""Passkey ceremonies and removal without coupling to the vault or HTTP."""

from collections.abc import Callable

from app.admin_access.domain.passkeys import (
    PasskeyLoginDenied,
    PasskeyNotFound,
    PasskeyOwnerNotFound,
    authorize_target,
    require_passkey_account,
)
from app.admin_access.ports import PasskeyLogin, PasskeyRegistration, PasskeyRemoval


async def authenticate_passkey[View](port: PasskeyLogin[View], *, named: bool) -> View:
    account = require_passkey_account(await port.named_account()) if named else None
    if not await port.select_credential(account.id if account else None):
        raise PasskeyLoginDenied("Passkey is not registered for this account")
    if account is None:
        account = require_passkey_account(await port.credential_account())
    # A discoverable credential uses a challenge without an account scope,
    # even after its stored credential has identified the owner.
    await port.consume_challenge(account.id if named else None)
    port.verify()
    await port.commit_counter()
    return await port.issue_session()


async def register_passkey(port: PasskeyRegistration, admin_id: int) -> None:
    await port.consume_challenge(admin_id)
    port.verify()
    await port.commit_credential()


async def remove_passkey(
    port: PasskeyRemoval, *, actor_id: int | None, passkey_id: int,
    enforce_other: Callable[[], None], target_id: int | None = None,
) -> None:
    if target_id is not None:
        authorize_target(actor_id, target_id, enforce_other=enforce_other)
        if not await port.admin_exists(target_id):
            raise PasskeyOwnerNotFound
    owner_id = target_id if target_id is not None else actor_id
    if owner_id is None:
        raise PasskeyNotFound

    try:
        if not await port.delete_owned(owner_id, passkey_id):
            raise PasskeyNotFound
        await port.commit()
    except Exception:
        await port.rollback()
        raise
