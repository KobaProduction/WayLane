"""Validate public XHTTP metadata against a native document without I/O."""

import re
from typing import Any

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


def valid_dns_name(value: str) -> bool:
    labels = value.split(".")
    return (
        len(value) <= 253
        and len(labels) >= 2
        and not labels[-1].isdigit()
        and all(_HOST_LABEL.fullmatch(label) for label in labels)
    )


def xhttp_protocol(entry: dict[str, Any]) -> dict[str, Any]:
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


def validate_publication_bindings(
    entries: list[dict[str, Any]],
    publications: list[tuple[str, str]],
) -> None:
    if len(publications) > MAX_XHTTP_PUBLICATIONS:
        raise ValueError("Too many public XHTTP mappings")
    names = {entry.get("name"): entry for entry in entries if isinstance(entry, dict)}
    if len({name for name, _ in publications}) != len(publications):
        raise ValueError("Duplicate public XHTTP listener mapping")
    for name, encryption in publications:
        entry = names.get(name)
        if entry is None:
            raise ValueError("Public XHTTP listener does not exist")
        protocol = xhttp_protocol(entry)
        server_decryption = protocol["protocol"].get("decryption", "none")
        if not isinstance(server_decryption, str) or (server_decryption == "none") != (
            encryption == "none"
        ):
            raise ValueError("Public XHTTP encryption does not match server mode")
        if server_decryption != "none" and encryption == server_decryption:
            raise ValueError("Server decryption cannot be published as client encryption")




def client_options(protocol: dict) -> dict:
    return {target: protocol[source] for source, target in _CLIENT_FIELDS.items() if source in protocol}
