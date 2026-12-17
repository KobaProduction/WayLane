"""Encode, verify and translate JWTs for administrator sessions."""

import hmac
from datetime import UTC, datetime, timedelta
from hashlib import sha256

import jwt

from app.admin_access.domain.sessions import accepts_admin_session_scope
from app.credential_material.adapters.signing_key import get_secret_key
from config import jwt_settings


def get_admin_token_binding(hashed_password: str, secret_key: str) -> str:
    """Derive an admin binding with the key already used to verify the token."""
    return hmac.new(secret_key.encode(), b"admin-token-binding:" + hashed_password.encode(), sha256).hexdigest()


async def create_admin_token(admin_id: int | None, username: str, hashed_password: str | None = None) -> str:
    data = {"sub": username, "access": "admin", "iat": datetime.now(UTC)}
    secret_key = await get_secret_key()
    if admin_id is not None:
        if not hashed_password:
            raise ValueError("Database admin tokens require a password hash")
        data["aid"] = int(admin_id)
        data["binding"] = get_admin_token_binding(hashed_password, secret_key)
    if jwt_settings.access_token_expire_minutes > 0:
        expire = datetime.now(UTC) + timedelta(minutes=jwt_settings.access_token_expire_minutes)
        data["exp"] = expire
    encoded_jwt = jwt.encode(data, secret_key, algorithm="HS256")
    return encoded_jwt


def _admin_payload(claims: dict) -> dict | None:
    username = claims.get("sub")
    access = claims.get("access")
    binding = claims.get("binding")
    if binding is not None and not isinstance(binding, str):
        return None
    try:
        aid = claims.get("aid")
        admin_id = int(aid) if aid is not None else None
    except (TypeError, ValueError):
        return None
    if not username or not accepts_admin_session_scope(access):
        return None
    try:
        created_at = datetime.fromtimestamp(claims["iat"], tz=UTC)
    except KeyError:
        created_at = None
    return {"admin_id": admin_id, "username": username, "created_at": created_at, "binding": binding}


async def get_admin_payload(token: str, *, secret_key: str | None = None) -> dict | None:
    """Decode an admin token, optionally reusing a previously loaded signing key."""
    try:
        if secret_key is None:
            secret_key = await get_secret_key()
        claims = jwt.decode(token, secret_key, algorithms=["HS256"], leeway=5)
        return _admin_payload(claims)
    except jwt.exceptions.PyJWTError:
        return None
