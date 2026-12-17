"""Explicit, revision-bound public XHTTP metadata; never send it to the Node."""

import json
from typing import Annotated, Any

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

from app.blazecore_xhttp.domain import MAX_XHTTP_PUBLICATIONS, valid_dns_name, validate_publication_bindings
from app.tls_material.adapters.vault import decrypt_private_key, encrypt_private_key


class XHTTPPublication(BaseModel):
    """Public ingress mapping, not a BlazeCore listener or routing instruction."""

    model_config = ConfigDict(extra="forbid", strict=True)
    name: str = Field(min_length=1, max_length=128)
    public_host: str = Field(min_length=3, max_length=253)
    public_port: Annotated[int, Field(ge=1, le=65535)]
    tls_sni: str = Field(min_length=3, max_length=253)
    http_host: str = Field(min_length=3, max_length=253)
    ingress_owner: str = Field(min_length=1, max_length=128)
    client_encryption: str = Field(min_length=1, max_length=2048)
    enabled: bool = False

    @field_validator("public_host", "tls_sni", "http_host")
    @classmethod
    def hostname(cls, value: str) -> str:
        if not valid_dns_name(value):
            raise ValueError("A lowercase public DNS hostname is required")
        return value

    @field_validator("name", "ingress_owner", "client_encryption")
    @classmethod
    def printable(cls, value: str) -> str:
        if value.strip() != value or any(ord(char) < 33 or ord(char) == 127 for char in value):
            raise ValueError("Publication fields cannot contain spaces or control characters")
        return value


def validate_xhttp_publications(entries: list[dict[str, Any]], publications: list[XHTTPPublication]) -> None:
    validate_publication_bindings(entries, [(item.name, item.client_encryption) for item in publications])


def decode_xhttp_publications(ciphertext: str | None) -> list[XHTTPPublication]:
    if ciphertext is None:
        return []
    try:
        payload = json.loads(decrypt_private_key(ciphertext))
        if not isinstance(payload, list) or len(payload) > MAX_XHTTP_PUBLICATIONS:
            raise ValueError
        return [XHTTPPublication.model_validate(item) for item in payload]
    except TypeError, ValueError, KeyError, ValidationError:
        raise ValueError("Protected public XHTTP mapping is unavailable") from None


def encode_xhttp_publications(publications: list[XHTTPPublication]) -> str | None:
    if not publications:
        return None
    data = [item.model_dump(mode="json") for item in publications]
    return encrypt_private_key(json.dumps(data, ensure_ascii=False, separators=(",", ":"), sort_keys=True))
