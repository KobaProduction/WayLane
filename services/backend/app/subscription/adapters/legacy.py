"""One exact, locally managed feed alias. No requests to the old panel."""

import json
import logging
from dataclasses import asdict, dataclass
from datetime import UTC, datetime, timedelta

from cryptography.fernet import Fernet, InvalidToken
from fastapi import HTTPException
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.credential_material.adapters.deployment_key import deployment_vault
from app.db.models import Subscription
from app.subscription.adapters.identity import previous_token_generation, subscription_from_token
from app.subscription.adapters.pasarguard import migration_digest
from app.subscription.domain.feed_identity import TOKEN_PATTERN
from app.subscription.domain.legacy_feed import (
    canonical_legacy_url,
    feed_alias_path,
    legacy_url_digest,
)
from config import subscription_env_settings

logger = logging.getLogger("app.subscription.access_response")


def feed_path(path: str) -> bool:
    return feed_alias_path(path, subscription_env_settings.path)


def canonical(value: str) -> str:
    return canonical_legacy_url(value, subscription_env_settings.path)


def vault() -> Fernet:
    try:
        return deployment_vault(context=b"waylane:legacy-url:v1")
    except ValueError:
        raise HTTPException(503, "Legacy URL encryption unavailable") from None


@dataclass(frozen=True)
class SavedAlias:
    url: str
    generation: int | None


def read_alias(row: Subscription) -> SavedAlias | None:
    if not row.legacy_ciphertext:
        return None
    try:
        raw = vault().decrypt(row.legacy_ciphertext.encode()).decode()
        if raw.startswith("{"):
            return SavedAlias(**json.loads(raw))
        # Earlier ciphertext contained just the URL retained at the last rotation.
        native = TOKEN_PATTERN.fullmatch(raw.rsplit("/", 1)[1])
        return SavedAlias(raw, row.access_generation - 1 if native else None)
    except (InvalidToken, ValueError, TypeError):
        raise HTTPException(503, "Legacy URL encryption unavailable") from None


async def alias_active(row: Subscription, saved: SavedAlias | None) -> bool:
    if not saved or not row.legacy_expires_at or row.legacy_digest != legacy_url_digest(saved.url):
        return False
    expiry = row.legacy_expires_at.replace(tzinfo=UTC)
    if expiry <= datetime.now(UTC):
        return False
    if saved.generation is not None:
        token = saved.url.rsplit("/", 1)[1]
        return await previous_token_generation(row, token, issued=saved.generation) is not None
    return await migration_digest(row.uuid, row.access_generation, expiry) == row.legacy_digest


async def _manual_alias(row: Subscription, url: str, primary: str, expiry: datetime) -> SavedAlias:
    base, token = url.rsplit("/", 1)
    if TOKEN_PATTERN.fullmatch(token):
        if base != _canonical_alias(primary).rsplit("/", 1)[0] and row.legacy_digest != legacy_url_digest(url):
            raise HTTPException(422, "Unrecognized subscription origin")
        generation = await previous_token_generation(row, token)
        if generation is not None:
            return SavedAlias(url, generation)
    elif await migration_digest(row.uuid, row.access_generation, expiry) == legacy_url_digest(url):
        return SavedAlias(url, None)
    raise HTTPException(422, "Unverified legacy subscription URL")


def _canonical_alias(value: str) -> str:
    try:
        return canonical(value)
    except ValueError:
        raise HTTPException(422, "Invalid legacy subscription URL") from None


async def set_alias(
    row: Subscription, value: str | None, expiry: datetime | None, *, previous: bool, primary: str,
) -> None:
    if not previous and not value:
        if expiry:
            raise HTTPException(422, "Expiry requires a legacy URL")
        row.clear_legacy_link()
        return
    now = datetime.now(UTC)
    expires = expiry.astimezone(UTC) if expiry else now + timedelta(days=7)
    if expires <= now:
        raise HTTPException(422, "Legacy expiry must be in the future")
    if previous and row.legacy_digest:
        raise HTTPException(409, "End the existing migration first")
    url = _canonical_alias(primary if previous else value or "")
    saved = SavedAlias(url, row.access_generation) if previous else await _manual_alias(row, url, primary, expires)
    fingerprint = legacy_url_digest(url)
    if row.legacy_digest != fingerprint:
        row.legacy_last_used_at = None
    row.legacy_digest = fingerprint
    row.legacy_ciphertext = vault().encrypt(json.dumps(asdict(saved)).encode()).decode()
    row.legacy_expires_at = expires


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
            url = canonical(self.url)
        except ValueError:
            return None
        row = await db.scalar(select(Subscription).where(
            Subscription.legacy_digest == legacy_url_digest(url),
            Subscription.legacy_expires_at > datetime.now(UTC),
        ))
        if row is None or not await alias_active(row, read_alias(row)):
            return None
        self.matched = row.legacy_digest
        return row

    async def record(self, db: AsyncSession, row: Subscription) -> None:
        now = datetime.now(UTC)
        result = await db.execute(update(Subscription).where(
            Subscription.uuid == row.uuid, Subscription.legacy_digest == self.matched,
            Subscription.access_generation == row.access_generation,
            Subscription.legacy_expires_at > now,
        ).values(legacy_last_used_at=now).execution_options(synchronize_session=False))
        if not result.rowcount:
            raise HTTPException(404, "Subscription not found")
        await db.commit()
        logger.info("Subscription event=legacy_link status=200")
