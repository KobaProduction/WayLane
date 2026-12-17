"""Encrypt and decrypt stored JSON v1 records using the authoritative document codec."""

from app.core_catalog_fields.domain.codec import (
    is_document_record,
    parse_source,
    project_record,
    serialize_source,
    source_record,
)
from app.core_configs_catalog.domain import SavedConfigurationError
from app.tls_material.adapters.vault import decrypt_private_key, encrypt_private_key


def encode_source(entries: list[dict]) -> str:
    return encrypt_private_key(serialize_source(entries))


def read_source(ciphertext: str | None) -> dict:
    return source_record([]) if ciphertext is None else parse_source(decrypt_private_key(ciphertext))


def modern_entries(ciphertext: str | None) -> list[dict]:
    """A named editor document is explicit; old stored pilot arrays are not converted."""
    if ciphertext is None:
        raise SavedConfigurationError("This profile is not a modern BlazeCore JSON v1 document")
    try:
        return project_record(read_source(ciphertext))
    except (TypeError, ValueError, KeyError):
        raise SavedConfigurationError("This profile is not a modern BlazeCore JSON v1 document") from None


def is_document_source(ciphertext: str | None) -> bool:
    return ciphertext is not None and is_document_record(decrypt_private_key(ciphertext))
