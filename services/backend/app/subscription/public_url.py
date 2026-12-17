"""Single source of public subscription URLs for every WayLane admin.

The authenticated management API and subscription projections must agree on
the same provider-issued native URL. Neither the admin identity nor private
backend addresses may determine the public origin.
"""

from fastapi import HTTPException

from app.db.models import Subscription
from app.subscription.adapters.identity import subscription_token
from app.subscription.domain.public_origin import normalize_public_origin
from config import subscription_env_settings


def _validated_public_origin(prefix: str, subscription: Subscription) -> str:
    try:
        return normalize_public_origin(prefix, subscription.uuid)
    except ValueError as exc:
        raise HTTPException(
            status_code=503, detail="Public subscription URL is not configured", headers={"Cache-Control": "no-store"},
        ) from exc


async def issue_public_subscription_url(subscription: Subscription, *, url_prefix: str) -> str:
    origin = _validated_public_origin(url_prefix, subscription)
    token = await subscription_token(subscription)
    return f"{origin}/{subscription_env_settings.path}/{token}"
