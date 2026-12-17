"""Render through the existing cache, template and settings adapter."""

from collections.abc import Awaitable, Callable
from typing import Literal

from app.models.settings import Subscription
from app.models.subscription_models import SubscriptionWithInbounds


class SubscriptionRenderer:
    def __init__(
        self, settings: Callable[[], Awaitable[Subscription]], generate: Callable[..., Awaitable[str | bytes]],
    ):
        self.settings, self.generate = settings, generate

    async def randomize(self) -> bool:
        return (await self.settings()).randomize_order

    async def render(
        self, user: SubscriptionWithInbounds, *, format_name: str, as_base64: bool | Literal[""], randomize: bool,
    ) -> str | bytes:
        return await self.generate(user=user, config_format=format_name, as_base64=as_base64, randomize_order=randomize)
