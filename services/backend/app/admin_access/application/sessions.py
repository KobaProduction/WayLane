"""Orchestrate lookups after credential decoding without handling passwords or keys."""
from collections.abc import Awaitable, Callable

from app.admin_access.domain.sessions import DisabledAccount, EnvironmentLoginDenied, PasswordRejected, SessionClaims
from app.admin_access.ports import APIKeyAdmission, LoginAdmission, PasswordTokenIssue, SessionDirectory


async def resolve_session[Account, View](
    directory: SessionDirectory[Account, View], claims: SessionClaims
) -> View | None:
    if claims.admin_id is not None:
        row = await directory.by_id(claims.admin_id)
    else:
        row = await directory.by_username(claims.username)
    if row is not None:
        return directory.view(row) if directory.valid_binding(row) else None
    if claims.admin_id is None:
        return directory.environment_identity(claims.username)
    return None


async def resolve_credentials[View](
    read_session: Callable[[], Awaitable[View | None]],
    read_key: Callable[[], Awaitable[View | None]],
    *,
    has_session: bool,
    allow_api_key: bool,
) -> View | None:
    account = await read_session() if has_session else None
    if not account and allow_api_key:
        account = await read_key()
    return account


async def validate_login[Account, View](port: LoginAdmission[Account, View]) -> View | None:
    account = await port.lookup()
    if account is not None:
        return port.project(account) if await port.password_matches(account) else None
    if not port.matches_environment():
        return None
    if not port.environment_allowed():
        raise EnvironmentLoginDenied("env admin not allowed in production")
    return port.project_environment()


async def issue_password_token[Account](port: PasswordTokenIssue[Account]) -> str:
    account = await port.verify_credentials()
    if not account:
        port.audit_failure()
        raise PasswordRejected("Incorrect username or password")
    if port.disabled(account):
        port.audit_failure()
        raise DisabledAccount("your account has been disabled")
    port.audit_success(account)
    return await port.issue(account)


async def resolve_api_key[Key, View](port: APIKeyAdmission[Key, View]) -> View | None:
    if not port.canonical_format():
        return None
    key = await port.lookup()
    if key is None or not port.usable(key):
        return None
    principal = await port.principal(key)
    if port.inherits_grants(key):
        return principal
    return port.project_restricted_grants(key, principal)
