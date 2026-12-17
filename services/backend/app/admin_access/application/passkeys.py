"""Retain ceremony ordering without WebAuthn bytes or cryptographic operations."""
from app.admin_access.domain.passkeys import PasskeyLoginDenied, require_passkey_account
from app.admin_access.ports import PasskeyLogin, PasskeyRegistration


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
