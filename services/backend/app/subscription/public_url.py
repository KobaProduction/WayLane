"""Single source of public subscription URLs for every WayLane admin.

The authenticated management API and subscription projections must agree on
the same provider-issued native URL. Neither the admin identity nor private
backend addresses may determine the public origin.
"""

from urllib.parse import urlsplit

from fastapi import HTTPException

from app.db.models import Subscription
from config import subscription_env_settings

from .identity import subscription_token


def _validated_public_origin(prefix: str, subscription: Subscription) -> str:
    origin = prefix.replace("*", subscription.uuid.hex[:16]).rstrip("/")
    try:
        parts = urlsplit(origin)
        _ = parts.port
    except ValueError:
        parts = None

    if (
        parts is None
        or not parts.hostname
        or parts.scheme not in {"http", "https"}
        or (parts.scheme == "http" and parts.hostname not in {"localhost", "127.0.0.1", "::1"})
        or parts.username is not None
        or parts.password is not None
        or parts.path not in {"", "/"}
        or parts.query
        or parts.fragment
        or any(ord(char) <= 32 or ord(char) == 127 for char in origin)
    ):
        raise HTTPException(
            status_code=503,
            detail="Public subscription URL is not configured",
            headers={"Cache-Control": "no-store"},
        )
    return origin


async def issue_public_subscription_url(subscription: Subscription, *, url_prefix: str) -> str:
    origin = _validated_public_origin(url_prefix, subscription)
    token = await subscription_token(subscription)
    return f"{origin}/{subscription_env_settings.path}/{token}"
