"""Produce a unique WireGuard key for each registration and access generation."""

from base64 import b64encode

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from app.core_runtime.adapters.keypair import get_wireguard_public_key


def device_keys(seed: bytes, access_nonce: bytes) -> tuple[str, str]:
    kdf = HKDF(algorithm=hashes.SHA256(), length=32, salt=access_nonce, info=b"waylane/wireguard/device/v1")
    private = b64encode(kdf.derive(seed)).decode("ascii")
    return private, get_wireguard_public_key(private)
