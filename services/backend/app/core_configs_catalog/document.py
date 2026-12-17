"""Encrypted JSON v1 adapter; retain stable names for existing callers."""

from app.core_catalog_fields.domain.codec import (
    import_document,
    is_document_record,
    parse_source,
    project_record,
    serialize_source,
    source_record,
)
from app.operation.tls_presets import decrypt_private_key, encrypt_private_key

__all__ = ["encode_source", "import_document", "is_document_source", "project_record", "read_source", "source_record"]


def encode_source(entries: list[dict]) -> str:
    return encrypt_private_key(serialize_source(entries))


def read_source(ciphertext: str | None) -> dict:
    return source_record([]) if ciphertext is None else parse_source(decrypt_private_key(ciphertext))


def is_document_source(ciphertext: str | None) -> bool:
    return ciphertext is not None and is_document_record(decrypt_private_key(ciphertext))
