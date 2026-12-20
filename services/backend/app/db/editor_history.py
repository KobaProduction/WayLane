"""Bounded encrypted editor snapshots. Only revision metadata leaves the API."""

import json
import os
from collections.abc import Sequence
from datetime import UTC, datetime

from sqlalchemy import delete, insert, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import core_editor_history as history
from app.tls_material.adapters.vault import decrypt_private_key, encrypt_private_key


async def stage_sqlite_cascade(
    db: AsyncSession, *, xray_ids: Sequence[int] = (), blaze_ids: Sequence[str] = (),
) -> None:
    """Mirror ON DELETE CASCADE even on SQLite connections without FK enforcement."""
    if db.bind is None or db.bind.dialect.name != "sqlite":
        return
    if xray_ids:
        await db.execute(delete(history).where(history.c.xray_id.in_(xray_ids)))
    if blaze_ids:
        await db.execute(delete(history).where(history.c.blaze_id.in_(blaze_ids)))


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
