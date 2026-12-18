import hmac
from datetime import UTC

from fastapi import Depends, HTTPException, Request, status
from fastapi.security import OAuth2PasswordBearer
from sqlalchemy import func, select

from app.admin_access.adapters.credentials import SQLKeyAdmission, SQLLoginAdmission
from app.admin_access.adapters.session_tokens import get_admin_payload, get_admin_token_binding
from app.admin_access.adapters.sessions import SQLSessionDirectory
from app.admin_access.application.sessions import resolve_api_key, resolve_credentials, resolve_session, validate_login
from app.admin_access.domain.sessions import (
    CredentialsMissing,
    DisabledAccount,
    EnvironmentLoginDenied,
    SessionClaims,
    require_active,
    reset_allows_session,
    session_matches_name,
)
from app.credential_material.adapters.signing_key import get_secret_key
from app.db import AsyncSession, get_db
from app.db.crud.api_key import API_KEY_PREFIX, get_api_key_by_raw_key
from app.db.models import Admin, AdminUsageLogs, Subscription
from app.models.admin import AdminDetails, AdminRoleData, AdminValidationResult
from app.models.admin_role import RoleAccess, RoleFeatures, RoleLimits, RolePermissions
from app.operation.permissions import PermissionDenied, enforce_permission, is_scope_all
from config import auth_settings, runtime_settings

oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/api/admin/token", auto_error=False)

# Owner-level role data given to env admins — full permissions, bypasses all checks
_ENV_ADMIN_ROLE = AdminRoleData(
    is_owner=True,
    permissions=RolePermissions(),  # is_owner=True bypasses permission checks entirely
    limits=RoleLimits(),
    features=RoleFeatures(),
    access=RoleAccess(),
)


def _session_claims(payload: dict) -> SessionClaims:
    return SessionClaims(
        payload.get("admin_id"), payload["username"], payload.get("created_at"), bool(payload.get("binding"))
    )


def _is_token_valid_for_admin(db_admin: Admin, payload: dict, secret_key: str) -> bool:
    """Match a signed token to the current database admin credentials."""
    claims = _session_claims(payload)
    if not session_matches_name(claims, username=db_admin.username):
        return False
    if not hmac.compare_digest(payload["binding"], get_admin_token_binding(db_admin.hashed_password, secret_key)):
        return False
    reset_at = db_admin.password_reset_at
    issued_after_reset = reset_allows_session(claims, reset_at=reset_at.astimezone(UTC) if reset_at else None)
    return issued_after_reset


def _extract_api_key(request: Request) -> str | None:
    auth = request.headers.get("Authorization")
    x_api_key = request.headers.get("X-Api-Key")

    if x_api_key:
        return x_api_key.strip()

    if not auth:
        return None

    scheme, _, credentials = auth.partition(" ")
    if not scheme or not credentials:
        return None

    scheme = scheme.lower().strip()
    credentials = credentials.strip()
    if scheme == "apikey":
        return credentials
    return None


async def _build_admin_metrics(db: AsyncSession, admin_id: int) -> tuple[int, int]:
    total_users = (
        await db.execute(select(func.count(Subscription.uuid)).where(Subscription.admin_id == admin_id))
    ).scalar() or 0
    reseted_usage = (
        await db.execute(
            select(func.coalesce(func.sum(AdminUsageLogs.used_traffic_at_reset), 0)).where(
                AdminUsageLogs.admin_id == admin_id
            )
        )
    ).scalar() or 0
    return int(total_users), int(reseted_usage)


async def get_admin_from_api_key(db: AsyncSession, raw_key: str, *, with_metrics: bool = False) -> AdminDetails | None:
    return await _get_admin_from_api_key_internal(db, raw_key, with_metrics=with_metrics)


async def _get_admin_from_api_key_internal(
    db: AsyncSession, raw_key: str, *, with_metrics: bool = False
) -> AdminDetails | None:
    """Authenticate a usable key and cap custom grants by the admin's current role."""
    admission = SQLKeyAdmission(
        db,
        raw_key,
        prefix=API_KEY_PREFIX,
        key_lookup=get_api_key_by_raw_key,
        metrics=_build_admin_metrics if with_metrics else None,
    )
    return await resolve_api_key(admission)


def _environment_admin_enabled() -> bool:
    return runtime_settings.debug


def _environment_identity(username: str) -> AdminDetails | None:
    if _environment_admin_enabled() and username in auth_settings.sudoers:
        return AdminDetails(username=username, role=_ENV_ADMIN_ROLE)
    return None


async def _get_session_admin(db: AsyncSession, token: str, *, with_metrics: bool) -> AdminDetails | None:
    secret_key = await get_secret_key()
    payload = await get_admin_payload(token, secret_key=secret_key)
    if not payload:
        return None

    directory = SQLSessionDirectory(
        db,
        with_metrics=with_metrics,
        accepts=lambda row: _is_token_valid_for_admin(row, payload, secret_key),
        environment=_environment_identity,
    )
    return await resolve_session(directory, _session_claims(payload))


async def get_admin(db: AsyncSession, token: str) -> AdminDetails | None:
    return await _get_session_admin(db, token, with_metrics=False)


async def get_admin_with_metrics(db: AsyncSession, token: str) -> AdminDetails | None:
    return await _get_session_admin(db, token, with_metrics=True)


async def _get_admin_from_request_credentials(
    request: Request,
    db: AsyncSession,
    token: str | None,
    *,
    with_metrics: bool = False,
    allow_api_key: bool = True,
) -> AdminDetails | None:
    async def read_session() -> AdminDetails | None:
        try:
            lookup = get_admin_with_metrics if with_metrics else get_admin
            return await lookup(db, token)
        except HTTPException as exc:
            if exc.status_code not in (status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN):
                raise
            return None

    async def read_key() -> AdminDetails | None:
        api_key = _extract_api_key(request)
        return await get_admin_from_api_key(db, api_key, with_metrics=with_metrics) if api_key else None

    return await resolve_credentials(read_session, read_key, has_session=bool(token), allow_api_key=allow_api_key)


async def get_current(request: Request, db: AsyncSession = Depends(get_db), token: str | None = Depends(oauth2_scheme)):
    return await get_current_for_request(request, db, token)


async def get_current_session(
    request: Request, db: AsyncSession = Depends(get_db), token: str | None = Depends(oauth2_scheme)
):
    """Require an admin session rather than an API key for credential enrollment."""
    return await get_current_for_request(request, db, token, allow_api_key=False)


async def get_current_for_request(
    request: Request,
    db: AsyncSession,
    token: str | None,
    *,
    with_metrics: bool = False,
    allow_api_key: bool = True,
) -> AdminDetails:
    admin = await _get_admin_from_request_credentials(
        request, db, token, with_metrics=with_metrics, allow_api_key=allow_api_key
    )

    try:
        require_active(admin.status if admin else None)
    except CredentialsMissing as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=str(exc),
            headers={"WWW-Authenticate": "Bearer"},
        ) from exc
    except DisabledAccount as exc:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=str(exc),
            headers={"WWW-Authenticate": "Bearer"},
        ) from exc
    return admin


async def get_current_with_metrics(
    request: Request,
    db: AsyncSession = Depends(get_db),
    token: str | None = Depends(oauth2_scheme),
):
    return await get_current_for_request(request, db, token, with_metrics=True)


async def require_permission_for_request(
    request: Request,
    db: AsyncSession,
    token: str | None,
    resource: str,
    action: str,
) -> AdminDetails:
    admin = await get_current_for_request(request, db, token)
    try:
        enforce_permission(admin, resource, action)
    except PermissionDenied as e:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(e))
    return admin


def require_permission(resource: str, action: str):
    """FastAPI dependency factory — checks RBAC permission for resource+action."""

    async def _check(admin: AdminDetails = Depends(get_current)):
        try:
            enforce_permission(admin, resource, action)
        except PermissionDenied as e:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(e))
        return admin

    return _check


def require_scope_all(resource: str, action: str):
    """
    FastAPI dependency factory — checks RBAC permission AND requires scope=all (or owner).
    Used for operations that affect all users regardless of ownership.
    """

    async def _check(admin: AdminDetails = Depends(get_current)):
        try:
            enforce_permission(admin, resource, action)
        except PermissionDenied as e:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(e))

        # Scope check: must be owner or have scope=ALL (or True = no scope restriction)
        if not is_scope_all(admin, resource, action):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Permission denied: {resource}.{action} requires scope=all",
            )
        return admin

    return _check


async def require_owner(admin: AdminDetails = Depends(get_current)):
    """FastAPI dependency — allows only the owner (is_owner=True)."""
    if not admin.is_owner:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Only the owner can perform this action")
    return admin


async def validate_admin(db: AsyncSession, username: str, password: str) -> AdminValidationResult | None:
    """Validate admin credentials against the database, with env admin fallback."""
    admission = SQLLoginAdmission(
        db, username, password, environment=lambda: auth_settings.sudoers, debug=_environment_admin_enabled,
    )
    try:
        return await validate_login(admission)
    except EnvironmentLoginDenied as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
