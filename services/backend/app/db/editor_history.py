"""Bounded encrypted editor snapshots. Only revision metadata leaves the API."""

import json
import os
from datetime import UTC, datetime

from sqlalchemy import delete, insert, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import core_editor_history as history
from app.tls_material.adapters.vault import decrypt_private_key, encrypt_private_key


async def remember(db: AsyncSession, identifier: int | str, revision: int, payload: dict) -> None:
    xray = isinstance(identifier, int)
    if xray and not os.getenv("WAYLANE_TLS_SECRET_KEY"):
        # Older Xray-only installations may not have a vault. Never fall back to plaintext.
        return
    document = f"xray:{identifier}" if xray else f"blazecore:{identifier}"
    blob = encrypt_private_key(json.dumps({"document": document, "revision": revision, "data": payload},
                                          separators=(",", ":"), ensure_ascii=False))
    await db.execute(insert(history).values(
        document=document, revision=revision, created_at=datetime.now(UTC), ciphertext=blob,
        xray_id=identifier if xray else None, blaze_id=None if xray else identifier,
    ))
    await db.execute(delete(history).where(history.c.document == document, history.c.revision <= revision - 20))


async def versions(db: AsyncSession, document: str) -> list[dict]:
    rows = await db.execute(select(history.c.revision, history.c.created_at).where(
        history.c.document == document,
    ).order_by(history.c.revision.desc()).limit(20))
    return [dict(row) for row in rows.mappings()]


async def snapshot(db: AsyncSession, document: str, revision: int) -> dict | None:
    ciphertext = await db.scalar(select(history.c.ciphertext).where(
        history.c.document == document, history.c.revision == revision,
    ))
    if not ciphertext:
        return None
    data = json.loads(decrypt_private_key(ciphertext))
    if data["document"] != document or data["revision"] != revision:
        raise ValueError("Invalid snapshot")
    return data["data"]
