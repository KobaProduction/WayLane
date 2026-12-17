"""TLS material failures and service-token normalization."""

import hashlib
import hmac
import secrets


class TlsPresetError(ValueError):
    """A TLS preset or target is invalid."""


def generate_service_token() -> str:
    return "wltls_" + secrets.token_urlsafe(36)


def token_digest(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def service_token_matches(token: str, expected_hash: str | None) -> bool:
    return bool(expected_hash and token.startswith("wltls_") and hmac.compare_digest(token_digest(token), expected_hash))
