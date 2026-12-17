"""TLS X.509 validation, protected storage, and per-node config materialization."""

import hashlib
import hmac
import os
from datetime import UTC, datetime

from cryptography import x509
from cryptography.fernet import Fernet, InvalidToken
from cryptography.hazmat.primitives import hashes, serialization
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.tls import tls_bindings


class TlsPresetError(ValueError):
    """A TLS preset or target is invalid."""


def _vault() -> Fernet:
    key = os.environ.get("WAYLANE_TLS_SECRET_KEY")
    if not key:
        raise TlsPresetError("WAYLANE_TLS_SECRET_KEY is not configured")
    try:
        return Fernet(key.encode("ascii"))
    except (ValueError, UnicodeEncodeError) as exc:
        raise TlsPresetError("TLS encryption key must be a valid Fernet key") from exc


def validate_certificate_pair(certificate: str, private_key: str) -> dict:
    if len(certificate.encode()) > 65536 or len(private_key.encode()) > 16384:
        raise TlsPresetError("Certificate or private key exceeds the supported size")
    try:
        cert = x509.load_pem_x509_certificate(certificate.encode())
        key = serialization.load_pem_private_key(private_key.encode(), password=None)
        pub = cert.public_key().public_bytes(
            serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo
        )
        key_pub = key.public_key().public_bytes(
            serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo
        )
    except (ValueError, TypeError) as exc:
        raise TlsPresetError("Certificate or private key is not valid unencrypted PEM") from exc
    if not hmac.compare_digest(pub, key_pub):
        raise TlsPresetError("Certificate does not match the private key")
    expiry = cert.not_valid_after_utc
    if expiry <= datetime.now(UTC):
        raise TlsPresetError("Certificate has expired")
    return {
        "fingerprint_sha256": cert.fingerprint(hashes.SHA256()).hex(),
        "subject": cert.subject.rfc4514_string()[:512],
        "not_after": expiry,
    }


def encrypt_private_key(private_key: str) -> str:
    return _vault().encrypt(private_key.encode()).decode("ascii")


def decrypt_private_key(ciphertext: str) -> str:
    try:
        return _vault().decrypt(ciphertext.encode("ascii")).decode()
    except InvalidToken as exc:
        raise TlsPresetError("TLS key decryption failed; verify the deployment key") from exc


def generate_service_token() -> str:
    import secrets
    return "wltls_" + secrets.token_urlsafe(36)


def token_digest(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def service_token_matches(token: str, expected_hash: str | None) -> bool:
    return bool(expected_hash and token.startswith("wltls_") and hmac.compare_digest(token_digest(token), expected_hash))


async def list_bindings(db: AsyncSession, preset_id: str) -> list[dict]:
    rows = (await db.execute(select(tls_bindings).where(tls_bindings.c.preset_id == preset_id))).mappings().all()
    return [dict(row) for row in rows]
