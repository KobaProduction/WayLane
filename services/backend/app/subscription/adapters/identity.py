"""Bind public feed identity signing and verification to key storage and subscription lookup."""

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.credential_material.adapters.signing_key import get_secret_key
from app.db.models import Subscription
from app.subscription.domain.feed_identity import authentic_feed_code, parse_feed_identity, signed_feed_code


def _access_code(subscription: Subscription, signing_key: str) -> str:
    return signed_feed_code(subscription.public_uuid, subscription.access_generation, subscription.access_nonce, signing_key)


async def subscription_token(subscription: Subscription) -> str:
    return f"{subscription.public_uuid}.{_access_code(subscription, await get_secret_key())}"


async def subscription_from_token(db: AsyncSession, token: str) -> Subscription | None:
    identity = parse_feed_identity(token)
    if identity is None:
        return None
    row = (await db.execute(select(Subscription).where(Subscription.public_uuid == identity.public_uuid))).scalar_one_or_none()
    if row is None:
        return None
    expected = _access_code(row, await get_secret_key())
    return row if authentic_feed_code(identity.signature, expected) else None


async def previous_token_generation(row: Subscription, token: str, *, issued: int | None = None) -> int | None:
    """Check this subscription's signed URLs. Older URLs omit their issuing generation."""
    identity = parse_feed_identity(token)
    if identity is None or identity.public_uuid == row.public_uuid:
        return None
    floor = row.migration_floor
    if issued is not None and not floor <= issued < row.access_generation:
        return None
    signing_key = await get_secret_key()
    # Resolve historical generation only on an explicit operator bind. Public reads check one generation.
    generations = (issued,) if issued is not None else range(row.access_generation - 1, floor - 1, -1)
    for generation in generations:
        expected = signed_feed_code(identity.public_uuid, generation, row.access_nonce, signing_key)
        if authentic_feed_code(identity.signature, expected):
            return generation
    return None
