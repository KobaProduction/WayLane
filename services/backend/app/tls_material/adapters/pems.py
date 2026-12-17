"""Parse and verify PEM certificate/key material without touching the fleet."""

import hmac
from datetime import UTC, datetime

from cryptography import x509
from cryptography.hazmat.backends import default_backend
from cryptography.hazmat.primitives import hashes, serialization

from app.tls_material.domain import TlsPresetError


def validate_certificate_pair(certificate: str, private_key: str) -> dict:
    if len(certificate.encode()) > 65536 or len(private_key.encode()) > 16384:
        raise TlsPresetError("Certificate or private key exceeds the supported size")
    cert, pub, key_pub = _decode_certificate_pair(certificate, private_key)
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


def _decode_certificate_pair(certificate: str, private_key: str):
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
    return cert, pub, key_pub


def get_cert_SANs(cert: bytes) -> list[str]:
    """Return SAN values as strings (IP SANs are ipaddress objects)."""
    cert = x509.load_pem_x509_certificate(cert, default_backend())
    san_list: list[str] = []
    for extension in cert.extensions:
        if isinstance(extension.value, x509.SubjectAlternativeName):
            for name in extension.value:
                san_list.append(str(name.value))
    return san_list
