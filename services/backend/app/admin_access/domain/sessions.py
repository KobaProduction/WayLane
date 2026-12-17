"""Session claims and ordered authentication outcomes (no credentials)."""
from dataclasses import dataclass
from datetime import datetime


@dataclass(frozen=True)
class SessionClaims:
    admin_id: int | None
    username: str
    created_at: datetime | None
    has_binding: bool


def accepts_admin_session_scope(access: object) -> bool:
    return access in ("admin", "sudo")


def session_matches_name(claims: SessionClaims, *, username: str) -> bool:
    return claims.username == username and claims.has_binding


def reset_allows_session(claims: SessionClaims, *, reset_at: datetime | None) -> bool:
    if reset_at is None:
        return True
    return claims.created_at is not None and reset_at <= claims.created_at


class CredentialsMissing(Exception):
    pass


class PasswordRejected(Exception):
    pass


class DisabledAccount(Exception):
    pass


class EnvironmentLoginDenied(Exception):
    pass


def require_active(account_status: str | None) -> None:
    if account_status is None:
        raise CredentialsMissing("Could not validate credentials")
    if account_status == "disabled":
        raise DisabledAccount("your account has been disabled")
