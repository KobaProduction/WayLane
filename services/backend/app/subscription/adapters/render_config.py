"""Render through the existing cache, template and settings adapter."""

from collections.abc import Awaitable, Callable
from functools import partial
from typing import Literal
from uuid import UUID

from sqlalchemy import select

from app.db.host_balancer import host_balancers
from app.models.settings import Subscription
from app.models.subscription_models import SubscriptionWithInbounds
from app.settings import subscription_settings
from app.subscription.adapters.client_templates import subscription_client_templates, subscription_xray_templates
from app.subscription.adapters.config_cache import (
    get_or_create_sub_config,
    get_sub_config,
    make_sub_config_key,
    put_sub_config,
)
from app.subscription.adapters.renderers.share import render_subscription
from app.subscription.application.xray_balancers import XrayBalancer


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
        return await generate_subscription(
            user, format_name, as_base64, randomize,
            render=self.generate, read_settings=self.settings,
        )


async def generate_subscription(
    user: SubscriptionWithInbounds, config_format: str, as_base64: bool,
    randomize_order: bool = False, *, render: Callable = render_subscription,
    read_settings: Callable = subscription_settings,
) -> str | bytes:
    key = make_sub_config_key(user, config_format, as_base64, randomize_order)
    produce = partial(
        render, user, config_format, as_base64, randomize_order,
        read_endpoints=read_confirmed_endpoints, read_balancers=read_active_balancers, read_hosts=read_hosts,
        read_templates=subscription_client_templates, read_xray_templates=subscription_xray_templates,
        read_settings=read_settings,
    )
    if config_format == "wireguard":
        return await get_or_create_sub_config(key, produce)
    cached = get_sub_config(key)
    if cached is not None:
        return cached
    config = await produce()
    put_sub_config(key, config)
    return config


async def read_confirmed_endpoints(user_id: UUID):
    from app.blazecore_grants.adapters import confirmed_blazecore_endpoints
    from app.db import GetDB

    async with GetDB() as db:
        return await confirmed_blazecore_endpoints(db, user_id)

async def read_active_balancers() -> list[XrayBalancer]:
    from app.db import GetDB

    stmt = select(host_balancers).where(host_balancers.c.is_disabled.is_(False)).order_by(host_balancers.c.id)
    async with GetDB() as db:
        rows = (await db.execute(stmt)).mappings().all()
    return [
        XrayBalancer(
            row["id"], row["name"], tuple(row["host_ids"]), row["strategy"], row["probe_interval"], row["hide_members"],
        )
        for row in rows
    ]

async def read_hosts():
    from app.host_rendering.adapters.runtime import host_manager

    return await host_manager.get_hosts()
