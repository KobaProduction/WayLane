"""One exact, locally managed feed alias. No requests to the old panel."""

import base64
import hmac
import os
from dataclasses import dataclass
from datetime import UTC, datetime

from cryptography.fernet import Fernet, InvalidToken
from fastapi import HTTPException
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Subscription
from app.subscription.adapters.identity import subscription_from_token
from app.subscription.domain.legacy_feed import (
    canonical_legacy_url,
    feed_alias_path,
    legacy_url_digest,
    must_use_keep_previous,
)
from config import subscription_env_settings


def feed_path(path: str) -> bool:
    return feed_alias_path(path, subscription_env_settings.path)


def canonical(value: str) -> str:
    return canonical_legacy_url(value, subscription_env_settings.path)


def vault() -> Fernet:
    # Separate the alias encryption key from the existing local deployment key.
    key = os.environ.get("WAYLANE_TLS_SECRET_KEY", "")
    try:
        raw = base64.b64decode(key, altchars=b"-_", validate=True)
        if len(raw) != 32:
            raise ValueError
    except ValueError:
        raise HTTPException(503, "Legacy URL encryption unavailable") from None
    return Fernet(base64.urlsafe_b64encode(hmac.digest(raw, b"waylane:legacy-url:v1", "sha256")))


def read_alias(row: Subscription) -> str | None:
    if not row.legacy_ciphertext:
        return None
    try:
        return vault().decrypt(row.legacy_ciphertext.encode()).decode()
    except InvalidToken:
        raise HTTPException(503, "Legacy URL encryption unavailable") from None


def set_alias(row: Subscription, value: str | None, expiry: datetime | None, *, previous: bool) -> None:
    if not value:
        if expiry:
            raise HTTPException(422, "Expiry requires a legacy URL")
        row.clear_legacy_link()
        return
    try:
        url = canonical(value)
    except ValueError:
        raise HTTPException(422, "Invalid legacy subscription URL") from None
    fingerprint = legacy_url_digest(url)
    # A signed WayLane link can only be retained by its own rotation.
    if must_use_keep_previous(url, fingerprint, row.legacy_digest, previous=previous):
        raise HTTPException(422, "Use keep_previous to retain a WayLane link")
    if row.legacy_digest != fingerprint:
        row.legacy_last_used_at = None
    row.legacy_digest = fingerprint
    row.legacy_ciphertext = vault().encrypt(url.encode()).decode()
    row.legacy_expires_at = expiry.astimezone(UTC) if expiry else None


@dataclass
class FeedLookup:
    url: str
    native: bool
    matched: str | None = None

    async def resolve(self, db: AsyncSession, token: str) -> Subscription | None:
        if self.native:
            current = await subscription_from_token(db, token)
            if current is not None:
                return current
        try:
            fingerprint = legacy_url_digest(canonical(self.url))
        except ValueError:
            return None
        row = await db.scalar(select(Subscription).where(
            Subscription.legacy_digest == fingerprint,
            Subscription.legacy_expires_at.is_(None) | (Subscription.legacy_expires_at > datetime.now(UTC)),
        ))
        if row is not None:
            self.matched = fingerprint
        return row

    async def record(self, db: AsyncSession, row: Subscription) -> None:
        now = datetime.now(UTC)
        result = await db.execute(update(Subscription).where(
            Subscription.uuid == row.uuid, Subscription.legacy_digest == self.matched,
            Subscription.access_generation == row.access_generation,
            Subscription.legacy_expires_at.is_(None) | (Subscription.legacy_expires_at > now),
        ).values(legacy_last_used_at=now).execution_options(synchronize_session=False))
        if not result.rowcount:
            raise HTTPException(404, "Subscription not found")
        await db.commit()
