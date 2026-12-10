"""Explicit, revision-bound public XHTTP metadata; never send it to the Node."""

import json
import re
from typing import Annotated, Any

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

from app.models.subscription import SubscriptionInboundData, TLSConfig, XHTTPTransportConfig
from app.operation.tls_presets import decrypt_private_key, encrypt_private_key

MAX_XHTTP_PUBLICATIONS = 16
_HOST_LABEL = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")
_CLIENT_FIELDS = {
    "scMaxEachPostBytes": "sc_max_each_post_bytes",
    "scMinPostsIntervalMs": "sc_min_posts_interval_ms",
    "xPaddingBytes": "x_padding_bytes",
    "xPaddingObfsMode": "x_padding_obfs_mode",
    "xPaddingKey": "x_padding_key",
    "xPaddingHeader": "x_padding_header",
    "xPaddingPlacement": "x_padding_placement",
    "xPaddingMethod": "x_padding_method",
    "uplinkHTTPMethod": "uplink_http_method",
    "sessionIDPlacement": "session_placement",
    "sessionIDKey": "session_key",
    "sessionIDTable": "session_id_table",
    "sessionIDLength": "session_id_length",
    "seqPlacement": "seq_placement",
    "seqKey": "seq_key",
    "uplinkDataPlacement": "uplink_data_placement",
    "uplinkDataKey": "uplink_data_key",
    "uplinkChunkSize": "uplink_chunk_size",
    "xmux": "xmux",
}
_SERVER_ONLY_FIELDS = {"type", "protocol", "mode", "path", "noSSEHeader", "scMaxBufferedPosts"}


def _valid_dns_name(value: str) -> bool:
    labels = value.split(".")
    return (
        len(value) <= 253
        and len(labels) >= 2
        and not labels[-1].isdigit()
        and all(_HOST_LABEL.fullmatch(label) for label in labels)
    )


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
        if not _valid_dns_name(value):
            raise ValueError("A lowercase public DNS hostname is required")
        return value

    @field_validator("name", "ingress_owner", "client_encryption")
    @classmethod
    def printable(cls, value: str) -> str:
        if value.strip() != value or any(ord(char) < 33 or ord(char) == 127 for char in value):
            raise ValueError("Publication fields cannot contain spaces or control characters")
        return value


def _xhttp_protocol(entry: dict[str, Any]) -> dict[str, Any]:
    protocol = entry.get("protocol")
    if not isinstance(protocol, dict) or protocol.get("type") != "xhttp":
        raise ValueError("Publication must reference a native XHTTP listener")
    vless = protocol.get("protocol")
    if (
        entry.get("transport", "tcp") != "tcp"
        or protocol.get("mode") != "packet-up"
        or not isinstance(vless, dict)
        or vless.get("type") != "vless"
        or vless.get("managed_users") is not True
    ):
        raise ValueError("Publication requires a managed VLESS packet-up listener")
    path = protocol.get("path")
    if not isinstance(path, str) or not path.startswith("/") or any(ord(c) < 32 for c in path):
        raise ValueError("Native XHTTP path must be an absolute HTTP path")
    if set(protocol) - (_SERVER_ONLY_FIELDS | set(_CLIENT_FIELDS)):
        raise ValueError("Native XHTTP client options are unsupported")
    return protocol


def validate_xhttp_publications(
    entries: list[dict[str, Any]],
    publications: list[XHTTPPublication],
) -> None:
    if len(publications) > MAX_XHTTP_PUBLICATIONS:
        raise ValueError("Too many public XHTTP mappings")
    names = {entry.get("name"): entry for entry in entries if isinstance(entry, dict)}
    if len({item.name for item in publications}) != len(publications):
        raise ValueError("Duplicate public XHTTP listener mapping")
    for item in publications:
        entry = names.get(item.name)
        if entry is None:
            raise ValueError("Public XHTTP listener does not exist")
        protocol = _xhttp_protocol(entry)
        server_decryption = protocol["protocol"].get("decryption", "none")
        if not isinstance(server_decryption, str) or (server_decryption == "none") != (
            item.client_encryption == "none"
        ):
            raise ValueError("Public XHTTP encryption does not match server mode")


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


def xhttp_subscription_inbound(
    node_uuid: str,
    publication: XHTTPPublication,
    entry: dict[str, Any],
) -> SubscriptionInboundData:
    protocol = _xhttp_protocol(entry)
    options = {target: protocol[source] for source, target in _CLIENT_FIELDS.items() if source in protocol}
    transport = XHTTPTransportConfig(path=protocol["path"], host=publication.http_host, mode="packet-up", **options)
    return SubscriptionInboundData(
        remark=f"BlazeCore XHTTP {publication.name}",
        inbound_tag=f"blazecore-{node_uuid}-xhttp-{publication.name}",
        protocol="vless",
        address=publication.public_host,
        port=publication.public_port,
        network="xhttp",
        tls_config=TLSConfig(tls="tls", sni=publication.tls_sni),
        transport_config=transport,
        encryption=publication.client_encryption,
    )
