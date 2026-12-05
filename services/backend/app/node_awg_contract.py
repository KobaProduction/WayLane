"""Capability and endpoint validation shared by AWG admission and delivery."""

import re
from ipaddress import ip_address
from typing import Any

AWG_ENDPOINT_CAPABILITY = "awg.peer.endpoint.v1"
_ENDPOINT = re.compile(r"(\[[0-9A-Fa-f:.]+\]|[0-9.]+):([1-9][0-9]{0,4})")


def validate_peer_endpoint(value: Any) -> None:
    """Accept only literal IP:port; DNS and shell/UAPI directives are not supported."""
    if not isinstance(value, str):
        raise ValueError("AWG peer endpoint must be a literal IP:port")
    if value == "":
        return
    match = _ENDPOINT.fullmatch(value)
    if not match:
        raise ValueError("AWG peer endpoint must be a literal IP:port")
    host, port = match.groups()
    bracketed = host.startswith("[")
    try:
        ip = ip_address(host[1:-1] if bracketed else host)
    except ValueError:
        raise ValueError("Invalid AWG peer endpoint") from None
    if bracketed != (ip.version == 6) or ip.is_unspecified or ip.is_multicast or int(port) > 65535:
        raise ValueError("Invalid AWG peer endpoint")


def requires_peer_endpoint(config: dict | None) -> bool:
    return bool(config and any("endpoint" in peer for peer in config.get("peers", [])))
