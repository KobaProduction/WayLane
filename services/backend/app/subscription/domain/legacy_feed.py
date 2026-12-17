"""Canonical exact-match aliases for locally retained subscription feed links."""

import hashlib
import re
from urllib.parse import urlsplit

from app.subscription.domain.feed_identity import TOKEN_PATTERN

_PATH = re.compile(r"/(?:[A-Za-z0-9._~-]+/)+[A-Za-z0-9._~-]{15,}/?")
_RESERVED = {"api", "dashboard", "docs", "redoc", "statics", "assets", "openapi.json"}


def feed_alias_path(path: str, native_path: str) -> bool:
    if not _PATH.fullmatch(path) or path.split("/")[1].lower() in _RESERVED:
        return False
    if any(segment in (".", "..") for segment in path.split("/")):
        return False
    native = "/" + native_path.strip("/") + "/"
    return not path.startswith(native) or "/" not in path[len(native):].rstrip("/")


def canonical_legacy_url(value: str, native_path: str) -> str:
    if not value.isascii() or any(ord(char) <= 32 or ord(char) == 127 for char in value) or any(c in value for c in "?#@\\%"):
        raise ValueError
    parsed = urlsplit(value)
    host = parsed.hostname
    if not host or not feed_alias_path(parsed.path, native_path) or not re.fullmatch(r"[a-z0-9.:-]+", host):
        raise ValueError
    if parsed.scheme != "https" and not (parsed.scheme == "http" and host in ("127.0.0.1", "localhost", "::1")):
        raise ValueError
    origin = f"[{host}]" if ":" in host else host
    if parsed.port is not None and parsed.port != (443 if parsed.scheme == "https" else 80):
        origin += f":{parsed.port}"
    return f"{parsed.scheme}://{origin}{parsed.path.rstrip('/')}"


def legacy_url_digest(url: str) -> str:
    return hashlib.sha256(url.encode()).hexdigest()


def must_use_keep_previous(url: str, fingerprint: str, stored_fingerprint: str | None, *, previous: bool) -> bool:
    return not previous and fingerprint != stored_fingerprint and bool(TOKEN_PATTERN.fullmatch(url.rsplit("/", 1)[1]))
