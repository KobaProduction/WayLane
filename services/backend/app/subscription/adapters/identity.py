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
