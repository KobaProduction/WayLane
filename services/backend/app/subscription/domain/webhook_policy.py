"""Pure policy for operator-approved subscription webhook destinations."""

import ipaddress
from urllib.parse import urlsplit


def _webhook_address(url: str) -> tuple[str, str]:
    try:
        parts = urlsplit(url)
        hostname = parts.hostname
        _ = parts.port
    except ValueError as error:
        raise ValueError("Webhook URL is malformed") from error
    if parts.scheme not in ("https", "http") or not hostname or parts.username or parts.password or parts.fragment:
        raise ValueError("Webhook requires a valid HTTP(S) URL without credentials/fragment")
    return parts.scheme, hostname.rstrip(".").lower()


def _is_internal(host: str, *, local_test: bool) -> bool:
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        return _is_internal_hostname(host, local_test=local_test)
    if address.is_link_local or address.is_reserved or address.is_multicast or address.is_unspecified:
        raise ValueError("Link-local, reserved, multicast and unspecified webhook addresses are prohibited")
    if address.is_loopback and not local_test:
        raise ValueError("Loopback webhook destinations are prohibited")
    return not address.is_global


def _is_internal_hostname(host: str, *, local_test: bool) -> bool:
    if (host in {"localhost", "localhost.localdomain"} or host.endswith(".localhost")) and not local_test:
        raise ValueError("Loopback webhook destinations are prohibited")
    return "." not in host or host.endswith((".internal", ".local", ".lan", ".home", ".home.arpa", ".intranet"))


def validate_destination(url: str, *, private_approved: bool, local_test: bool) -> str:
    scheme, host = _webhook_address(url)
    internal = _is_internal(host, local_test=local_test)
    if internal and not private_approved and not local_test:
        raise ValueError("Private/internal webhook destinations require explicit UI approval")
    if scheme != "https" and not local_test and (not private_approved or not internal):
        raise ValueError("Webhook URL must use HTTPS unless an internal HTTP destination is explicitly approved")
    return url
