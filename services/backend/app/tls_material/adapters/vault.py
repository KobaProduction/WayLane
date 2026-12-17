"""Read the configured Fernet vault at the private storage edge."""

import os

from cryptography.fernet import Fernet, InvalidToken

from app.tls_material.domain import TlsPresetError


def _vault() -> Fernet:
    key = os.environ.get("WAYLANE_TLS_SECRET_KEY")
    if not key:
        raise TlsPresetError("WAYLANE_TLS_SECRET_KEY is not configured")
    try:
        return Fernet(key.encode("ascii"))
    except (ValueError, UnicodeEncodeError) as exc:
        raise TlsPresetError("TLS encryption key must be a valid Fernet key") from exc


def encrypt_private_key(private_key: str) -> str:
    return _vault().encrypt(private_key.encode()).decode("ascii")


def decrypt_private_key(ciphertext: str) -> str:
    try:
        return _vault().decrypt(ciphertext.encode("ascii")).decode()
    except InvalidToken as exc:
        raise TlsPresetError("TLS key decryption failed; verify the deployment key") from exc
