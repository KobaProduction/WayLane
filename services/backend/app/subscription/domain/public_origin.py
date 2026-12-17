"""Validate the configured public feed origin before composing a bearer URL."""

from urllib.parse import SplitResult, urlsplit
from uuid import UUID


def normalize_public_origin(prefix: str, subject: UUID) -> str:
    origin = prefix.replace("*", subject.hex[:16]).rstrip("/")
    parts = urlsplit(origin)
    _ = parts.port
    if not _allowed_origin(parts) or any(ord(char) <= 32 or ord(char) == 127 for char in origin):
        raise ValueError("Invalid public subscription origin")
    return origin


def _allowed_origin(parts: SplitResult) -> bool:
    if not parts.hostname or parts.scheme not in {"http", "https"}:
        return False
    if parts.scheme == "http" and parts.hostname not in {"localhost", "127.0.0.1", "::1"}:
        return False
    return (
        parts.username is None and parts.password is None and parts.path in ("", "/")
        and not parts.query and not parts.fragment
    )
