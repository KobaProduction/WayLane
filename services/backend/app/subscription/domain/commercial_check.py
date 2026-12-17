"""Canonical signing bytes and accepted outcomes for a commercial access check."""

import hashlib
import hmac
import json
from uuid import UUID

_PURPOSE = b"intens:waylane:subscription-access:v1\n"


def signed_commercial_body(subscription_uuid: UUID, secret: str, timestamp: str) -> tuple[bytes, str]:
    body = json.dumps({"subscription_uuid": str(subscription_uuid)}, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    signed = _PURPOSE + timestamp.encode("ascii") + b"\n" + body
    signature = hmac.new(secret.encode("utf-8"), signed, hashlib.sha256).hexdigest()
    return body, "sha256=" + signature


def commercial_response(status: int) -> bool | None:
    if status == 204:
        return True
    if status == 403:
        return False
    return None
