"""SQL creation, WireGuard preparation, and post-commit delivery for subscriptions."""

import asyncio
from collections.abc import Awaitable, Callable
from typing import Protocol

from sqlalchemy.exc import IntegrityError

from app.db import AsyncSession
from app.db.crud.admin import get_admin
from app.db.crud.subscription import create_subscription, refresh_and_load_subscription
from app.db.models import Group, Subscription, SubscriptionTemplate
from app.db.subscription_reconcile import commit_with_reconcile_intent
from app.hwid_policy.adapters import resolve_effective_hwid_settings
from app.models.admin import AdminDetails
from app.models.proxy import ProxyTable
from app.models.settings import HWIDSettings
from app.models.subscription_models import SubscriptionCreate, SubscriptionNotificationResponse
from app.notification_delivery.adapters import events as notification
from app.observability.adapters.logging import get_logger
from app.subscription.adapters.delivery_runtime import sync_subscription_access
from app.subscription.domain.device import DeviceBounds, device_limit

logger = get_logger("subscription-operation")


class CreateHooks(Protocol):
    async def _enforce_manual_subscription_write_access(self, admin: AdminDetails, db: AsyncSession) -> None: ...
    async def _enforce_subscription_limits(self, db: AsyncSession, admin: AdminDetails, **kwargs) -> None: ...
    async def _get_validated_template_with_access(
        self, db: AsyncSession, template_id: int, admin: AdminDetails,
    ) -> SubscriptionTemplate: ...
    async def validate_all_groups(self, db: AsyncSession, new_user: SubscriptionCreate, admin: AdminDetails) -> list[Group]: ...
    async def _prepare_subscription_proxy_settings(
        self, db: AsyncSession, groups: list[Group], proxy_settings: ProxyTable,
    ) -> ProxyTable: ...
    async def validate_subscription(self, db_user: Subscription) -> SubscriptionNotificationResponse: ...
    async def raise_error(self, message: str, code: int, db: AsyncSession | None = None): ...


class SqlCreateAccount:
    def __init__(
        self, db: AsyncSession, draft: SubscriptionCreate, admin: AdminDetails, hooks: CreateHooks,
        *, read_hwid: Callable[[], Awaitable[HWIDSettings]],
    ):
        self.db, self.draft, self.admin, self.hooks = db, draft, admin, hooks
        self.read_hwid = read_hwid
        self.groups: list[Group] = []
        self.created: Subscription | None = None

    async def require_manual_access(self) -> None:
        await self.hooks._enforce_manual_subscription_write_access(self.admin, self.db)

    async def device_bounds(self) -> DeviceBounds:
        effective = resolve_effective_hwid_settings(await self.read_hwid(), self.admin.role.hwid if self.admin.role else None)
        return DeviceBounds(
            device_limit(self.draft.hwid_limit, effective),
            effective.min_limit if effective else None, effective.max_limit if effective else None,
            self.admin.is_owner,
        )

    async def check_role_limits(self, device_limit: int | None) -> None:
        draft = self.draft
        await self.hooks._enforce_subscription_limits(
            self.db, self.admin, data_limit=draft.data_limit, expire=draft.expire, status=draft.status,
            on_hold_expire_duration=draft.on_hold_expire_duration, on_hold_timeout=draft.on_hold_timeout,
            hwid_limit=device_limit, data_limit_reset_strategy=draft.data_limit_reset_strategy,
            next_plan=draft.next_plan, check_max_users=True,
        )

    async def prepare(self) -> None:
        if self.draft.next_plan is not None and self.draft.next_plan.subscription_template_id is not None:
            await self.hooks._get_validated_template_with_access(
                self.db, self.draft.next_plan.subscription_template_id, self.admin,
            )
        self.groups = await self.hooks.validate_all_groups(self.db, self.draft, self.admin)

    async def insert(self) -> None:
        db_admin = await get_admin(self.db, self.admin.username, load_users=False, load_usage_logs=False)
        # Peer IPs are allocated by the pool, never accepted from the input.
        self.draft.proxy_settings.wireguard.peer_ips = []
        self.draft.proxy_settings = await self.hooks._prepare_subscription_proxy_settings(
            self.db, self.groups, self.draft.proxy_settings,
        )
        try:
            self.created = await create_subscription(self.db, self.draft, self.groups, db_admin, commit=False)
            await commit_with_reconcile_intent(self.db)
            await refresh_and_load_subscription(self.db, self.created)
        except IntegrityError:
            await self.hooks.raise_error(message="Subscription already exists", code=409, db=self.db)
        except ValueError as exc:
            await self.hooks.raise_error(message=str(exc), code=400, db=self.db)

    async def publish(self) -> SubscriptionNotificationResponse:
        assert self.created is not None
        await sync_subscription_access(self.created)
        user = await self.hooks.validate_subscription(self.created)
        logger.info(f'New subscription "{self.created.uuid}" added by admin "{self.admin.username}"')
        asyncio.create_task(notification.create_subscription(user, self.admin))
        return user
