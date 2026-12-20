"""Read the configured Fernet vault at the private storage edge."""

from cryptography.fernet import Fernet, InvalidToken

from app.credential_material.adapters.deployment_key import deployment_vault
from app.tls_material.domain import TlsPresetError


def _vault() -> Fernet:
    try:
        return deployment_vault()
    except ValueError as exc:
        raise TlsPresetError(str(exc)) from exc


def encrypt_private_key(private_key: str) -> str:
    return _vault().encrypt(private_key.encode()).decode("ascii")


def decrypt_private_key(ciphertext: str) -> str:
    try:
        return _vault().decrypt(ciphertext.encode("ascii")).decode()
    except InvalidToken as exc:
        raise TlsPresetError("TLS key decryption failed; verify the deployment key") from exc
