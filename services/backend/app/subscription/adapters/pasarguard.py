"""Verify an offline, operator-signed export of previously issued PasarGuard links."""

import asyncio
import base64
import json
import os
import re
from datetime import UTC, datetime
from pathlib import Path
from uuid import UUID

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey


def _verified_export(path: str, public_key: str) -> dict:
    try:
        payload = Path(path).read_bytes()
        signature = Path(path + ".sig").read_bytes()
        key = Ed25519PublicKey.from_public_bytes(base64.b64decode(public_key, validate=True))
        key.verify(signature, payload)
        entries = json.loads(payload)
        return entries if isinstance(entries, dict) else {}
    except (OSError, InvalidSignature, ValueError, RecursionError):
        return {}


async def migration_digest(subscription_id: UUID, generation: int, expiry: datetime | None = None) -> str | None:
    path = os.environ.get("WAYLANE_PASARGUARD_MIGRATIONS_FILE")
    key = os.environ.get("WAYLANE_PASARGUARD_MIGRATION_PUBLIC_KEY")
    if not path or not key:
        return None
    entries = await asyncio.to_thread(_verified_export, path, key)
    entry = entries.get(str(subscription_id))
    if not isinstance(entry, dict) or entry.get("generation") != generation:
        return None
    try:
        deadline = datetime.fromisoformat(entry["valid_until"])
        if deadline <= datetime.now(UTC) or (expiry and expiry > deadline):
            return None
    except (KeyError, TypeError, ValueError):
        return None
    digest = entry.get("url_sha256")
    return digest if isinstance(digest, str) and re.fullmatch("[a-f0-9]{64}", digest) else None
