"""UUIDv4 bearer feed identities and their canonical signature bytes."""

import base64
import hmac
import re
from dataclasses import dataclass
from hashlib import sha256
from uuid import UUID

TOKEN_PATTERN = re.compile(r"^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.([A-Za-z0-9_-]{43})$")


@dataclass(frozen=True)
class FeedIdentity:
    public_uuid: UUID
    signature: str


def parse_feed_identity(token: str) -> FeedIdentity | None:
    match = TOKEN_PATTERN.fullmatch(token)
    if match is None:
        return None
    subject = UUID(match.group(1))
    if subject.version != 4 or str(subject) != match.group(1):
        return None
    return FeedIdentity(subject, match.group(2))


def signed_feed_code(public_uuid: UUID, generation: int, nonce: bytes, signing_key: str) -> str:
    payload = b"waylane:subscription-access:v1:\n" + public_uuid.bytes + generation.to_bytes(8, "big") + nonce
    digest = hmac.new(signing_key.encode("utf-8"), payload, sha256).digest()
    return base64.urlsafe_b64encode(digest).decode("ascii").rstrip("=")


def authentic_feed_code(provided: str, expected: str) -> bool:
    return hmac.compare_digest(provided, expected)
