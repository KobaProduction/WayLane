"""Deployment key decoding at the storage boundary."""

import base64
import hmac
import os

from cryptography.fernet import Fernet


def deployment_key() -> bytes:
    value = os.environ.get("WAYLANE_TLS_SECRET_KEY", "")
    if not value:
        raise ValueError("WAYLANE_TLS_SECRET_KEY is not configured")
    try:
        key = base64.b64decode(value, altchars=b"-_", validate=True)
        if len(key) != 32:
            raise ValueError
    except ValueError as exc:
        raise ValueError("TLS encryption key must be a valid Fernet key") from exc
    return key


def deployment_vault(*, context: bytes | None = None) -> Fernet:
    key = deployment_key()
    if context is not None:
        key = hmac.digest(key, context, "sha256")
    return Fernet(base64.urlsafe_b64encode(key))
