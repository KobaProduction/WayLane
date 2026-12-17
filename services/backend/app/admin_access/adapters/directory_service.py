"""Bind admin application use cases to SQL, deferring transport errors to the caller."""

import warnings
from collections.abc import Callable
from contextlib import asynccontextmanager
from datetime import datetime as dt
from typing import Protocol

from app.admin_access.adapters.account_queries import SQLAccountBatch, SQLAccountDirectory, SQLAccountUsageReset
from app.admin_access.adapters.accounts import (
    SQLAccountCreation,
    SQLAccountModification,
    SQLAccountRemoval,
    actor,
    identity,
)
from app.admin_access.adapters.managed_subscriptions import SQLManagedSubscriptions
from app.admin_access.application.account_queries import (
    delete_selected,
    directory_page,
    directory_simple,
    read_usage,
    remove_admin_subscriptions,
    reset_selected,
    reset_usage,
    run_subscription_action,
    set_enabled,
    toggle_admin_subscriptions,
)
from app.admin_access.application.accounts import create_account, edit_account, remove_account
from app.admin_access.domain.account_queries import AccountsMissing, UsageRange
from app.admin_access.domain.accounts import (
    AccountDenied,
    AccountEdit,
    CoreOwnedSubscriptions,
    DuplicateAccount,
    require_visible,
)
from app.db import AsyncSession
from app.db.models import Admin, Subscription
from app.models.admin import (
    AdminCreate,
    AdminDetails,
    AdminListQuery,
    AdminModify,
    AdminSimple,
    AdminSimpleListQuery,
    AdminsResponse,
    AdminsSimpleResponse,
    AdminUsageQuery,
    BulkAdminsActionResponse,
    BulkAdminSelection,
    RemoveAdminsResponse,
)
from app.models.stats import Period, SubscriptionUsageStatsList
from app.models.subscription_models import SubscriptionNotificationResponse
from app.subscription.adapters.delivery_runtime import sync_subscriptions


class AdminBoundary(Protocol):
    async def raise_error(self, message: str, code: int) -> None: ...
    async def get_validated_admin(self, db: AsyncSession, username: str) -> Admin: ...
    async def get_validated_admin_by_id(self, db: AsyncSession, id: int) -> Admin: ...
    async def validate_dates(
        self, start: dt | None, end: dt | None, set_default_values: bool,
    ) -> tuple[dt, dt]: ...


class SubscriptionProjection(Protocol):
    async def validate_subscription(self, row: Subscription) -> SubscriptionNotificationResponse: ...


class AdminOperation:
    def __init__(self, boundary: AdminBoundary, project_subscriptions: Callable[[], SubscriptionProjection]):
        self.boundary = boundary
        self.project_subscriptions = project_subscriptions

    @asynccontextmanager
    async def _account_errors(self):
        try:
            yield
        except AccountsMissing as exc:
            await self.boundary.raise_error(message=str(exc), code=404)
        except AccountDenied as exc:
            await self.boundary.raise_error(message=str(exc), code=403)
        except (DuplicateAccount, CoreOwnedSubscriptions) as exc:
            await self.boundary.raise_error(message=str(exc), code=409)

    def _managed_subscriptions(self, db: AsyncSession, db_admin: Admin, current_admin: AdminDetails):
        validator = None

        async def serialize(user):
            nonlocal validator
            if validator is None:
                validator = self.project_subscriptions()
            return await validator.validate_subscription(user)

        return SQLManagedSubscriptions(db, db_admin, current_admin, sync=sync_subscriptions, serialize=serialize)

    async def _toggle_managed_subscriptions(self, db, db_admin, admin, *, activate: bool) -> None:
        async with self._account_errors():
            await toggle_admin_subscriptions(self._managed_subscriptions(db, db_admin, admin), activate=activate)

    async def _ensure_owner_target_access(self, db_admin: Admin, current_admin: AdminDetails) -> None:
        async with self._account_errors():
            require_visible(actor(current_admin), identity(db_admin))

    async def create_admin(self, db: AsyncSession, new_admin: AdminCreate, admin: AdminDetails) -> AdminDetails:
        """Create a new admin."""
        store = SQLAccountCreation(db, new_admin, admin.username)
        async with self._account_errors():
            await create_account(new_admin.role_id, store)
        return store.record

    async def modify_admin(
        self, db: AsyncSession, username: str, modified_admin: AdminModify, current_admin: AdminDetails
    ) -> AdminDetails:
        warnings.warn(
            "modify_admin(username, ...) is deprecated. Use modify_admin_by_id(admin_id, ...).",
            DeprecationWarning,
            stacklevel=2,
        )
        db_admin = await self.boundary.get_validated_admin(db, username=username)
        await self._ensure_owner_target_access(db_admin, current_admin)
        return await self._modify_admin(db, db_admin, modified_admin, current_admin)

    async def _modify_admin(
        self, db: AsyncSession, db_admin: Admin, modified_admin: AdminModify, current_admin: AdminDetails
    ) -> AdminDetails:
        """Modify an existing admin's details."""
        store = SQLAccountModification(db, db_admin, modified_admin, current_admin.username)
        change = AccountEdit(modified_admin.role_id, modified_admin.status)
        async with self._account_errors():
            await edit_account(actor(current_admin), identity(db_admin), change, store)
        return store.view

    async def modify_admin_by_id(
        self, db: AsyncSession, admin_id: int, modified_admin: AdminModify, current_admin: AdminDetails
    ) -> AdminDetails:
        db_admin = await self.boundary.get_validated_admin_by_id(db, admin_id)
        await self._ensure_owner_target_access(db_admin, current_admin)
        return await self._modify_admin(db, db_admin, modified_admin, current_admin)

    async def remove_admin(self, db: AsyncSession, username: str, current_admin: AdminDetails | None = None):
        warnings.warn(
            "remove_admin(username, ...) is deprecated. Use remove_admin_by_id(admin_id, ...).",
            DeprecationWarning,
            stacklevel=2,
        )
        db_admin = await self.boundary.get_validated_admin(db, username=username)
        if current_admin is not None:
            await self._ensure_owner_target_access(db_admin, current_admin)
        await self._remove_admin(db, db_admin, current_admin)

    async def _remove_admin(self, db: AsyncSession, db_admin: Admin, current_admin: AdminDetails | None = None):
        """Remove an admin from the database."""
        store = SQLAccountRemoval(db, db_admin, current_admin.username if current_admin is not None else None)
        async with self._account_errors():
            await remove_account(identity(db_admin), store)

    async def remove_admin_by_id(self, db: AsyncSession, admin_id: int, current_admin: AdminDetails | None = None):
        db_admin = await self.boundary.get_validated_admin_by_id(db, admin_id)
        if current_admin is not None:
            await self._ensure_owner_target_access(db_admin, current_admin)
        await self._remove_admin(db, db_admin, current_admin)

    async def get_admins(self, db: AsyncSession, query: AdminListQuery, admin: AdminDetails) -> AdminsResponse:
        """Retrieve a list of admins with optional filters and pagination."""
        admins, total, active, disabled, limited = await directory_page(
            SQLAccountDirectory(db), query.model_dump(), actor(admin)
        )
        return AdminsResponse(admins=admins, total=total, active=active, disabled=disabled, limited=limited)

    async def get_admins_simple(
        self, db: AsyncSession, query: AdminSimpleListQuery, admin: AdminDetails
    ) -> AdminsSimpleResponse:
        """Get lightweight admin list with only id and username."""
        rows, total = await directory_simple(SQLAccountDirectory(db), query.model_dump(), actor(admin))
        admins = [AdminSimple(id=row[0], username=row[1]) for row in rows]
        return AdminsSimpleResponse(admins=admins, total=total)

    async def get_admins_count(self, db: AsyncSession) -> int:
        return await SQLAccountDirectory(db).count()

    async def disable_all_active_users(self, db: AsyncSession, username: str, admin: AdminDetails):
        warnings.warn(
            "disable_all_active_users(username, ...) is deprecated. Use disable_all_active_users_by_id(admin_id, ...).",
            DeprecationWarning,
            stacklevel=2,
        )
        db_admin = await self.boundary.get_validated_admin(db, username=username)
        await self._ensure_owner_target_access(db_admin, admin)
        await self._disable_all_active_users_for_admin(db, db_admin, admin)

    async def _disable_all_active_users_for_admin(self, db: AsyncSession, db_admin: Admin, admin: AdminDetails):
        await self._toggle_managed_subscriptions(db, db_admin, admin, activate=False)

    async def disable_all_active_users_by_id(self, db: AsyncSession, admin_id: int, admin: AdminDetails):
        db_admin = await self.boundary.get_validated_admin_by_id(db, admin_id)
        await self._ensure_owner_target_access(db_admin, admin)
        await self._disable_all_active_users_for_admin(db, db_admin, admin)

    async def activate_all_disabled_users(self, db: AsyncSession, username: str, admin: AdminDetails):
        warnings.warn(
            "activate_all_disabled_users(username, ...) is deprecated. Use activate_all_disabled_users_by_id(admin_id, ...).",
            DeprecationWarning,
            stacklevel=2,
        )
        db_admin = await self.boundary.get_validated_admin(db, username=username)
        await self._ensure_owner_target_access(db_admin, admin)
        await self._activate_all_disabled_users_for_admin(db, db_admin, admin)

    async def _activate_all_disabled_users_for_admin(self, db: AsyncSession, db_admin: Admin, admin: AdminDetails):
        await self._toggle_managed_subscriptions(db, db_admin, admin, activate=True)

    async def activate_all_disabled_users_by_id(self, db: AsyncSession, admin_id: int, admin: AdminDetails):
        db_admin = await self.boundary.get_validated_admin_by_id(db, admin_id)
        await self._ensure_owner_target_access(db_admin, admin)
        await self._activate_all_disabled_users_for_admin(db, db_admin, admin)

    async def remove_all_users(self, db: AsyncSession, username: str, admin: AdminDetails) -> int:
        warnings.warn(
            "remove_all_users(username, ...) is deprecated. Use remove_all_users_by_id(admin_id, ...).",
            DeprecationWarning,
            stacklevel=2,
        )
        db_admin = await self.boundary.get_validated_admin(db, username=username)
        await self._ensure_owner_target_access(db_admin, admin)
        return await self._remove_all_users_for_admin(db, db_admin, admin)

    async def _remove_all_users_for_admin(self, db: AsyncSession, db_admin: Admin, admin: AdminDetails) -> int:
        """Delete all users that belong to the specified admin."""
        async with self._account_errors():
            return await remove_admin_subscriptions(self._managed_subscriptions(db, db_admin, admin))

    async def remove_all_users_by_id(self, db: AsyncSession, admin_id: int, admin: AdminDetails) -> int:
        db_admin = await self.boundary.get_validated_admin_by_id(db, admin_id)
        await self._ensure_owner_target_access(db_admin, admin)
        return await self._remove_all_users_for_admin(db, db_admin, admin)

    async def reset_admin_usage(self, db: AsyncSession, username: str, admin: AdminDetails) -> AdminDetails:
        warnings.warn(
            "reset_admin_usage(username, ...) is deprecated. Use reset_admin_usage_by_id(admin_id, ...).",
            DeprecationWarning,
            stacklevel=2,
        )
        db_admin = await self.boundary.get_validated_admin(db, username=username)
        await self._ensure_owner_target_access(db_admin, admin)
        return await self._reset_admin_usage(db, db_admin, admin)

    async def _reset_admin_usage(self, db: AsyncSession, db_admin: Admin, admin: AdminDetails) -> AdminDetails:
        """Reset an admin's traffic usage and log the action."""
        return await reset_usage(SQLAccountUsageReset(db, db_admin, admin.username))

    async def reset_admin_usage_by_id(self, db: AsyncSession, admin_id: int, admin: AdminDetails) -> AdminDetails:
        db_admin = await self.boundary.get_validated_admin_by_id(db, admin_id)
        await self._ensure_owner_target_access(db_admin, admin)
        return await self._reset_admin_usage(db, db_admin, admin)

    async def get_admin_usage(
        self, db: AsyncSession, username: str, admin: AdminDetails, query: AdminUsageQuery
    ) -> SubscriptionUsageStatsList:
        warnings.warn(
            "get_admin_usage(username, ...) is deprecated. Use get_admin_usage_by_id(admin_id, ...).",
            DeprecationWarning,
            stacklevel=2,
        )
        db_admin = await self.boundary.get_validated_admin(db, username=username)
        await self._ensure_owner_target_access(db_admin, admin)
        return await self._get_admin_usage(
            db,
            db_admin,
            admin,
            start=query.start,
            end=query.end,
            period=query.period,
            node_id=query.node_id,
            group_by_node=query.group_by_node,
        )

    async def _get_admin_usage(
        self,
        db: AsyncSession,
        db_admin: Admin,
        admin: AdminDetails,
        start: dt | None = None,
        end: dt | None = None,
        period: Period = Period.hour,
        node_id: int | None = None,
        group_by_node: bool = False,
    ) -> SubscriptionUsageStatsList:
        """Get aggregated usage for an admin's users."""
        start, end = await self.boundary.validate_dates(start, end, True)

        async with self._account_errors():
            return await read_usage(
                SQLAccountDirectory(db, admin),
                db_admin.id,
                is_self=db_admin.username == admin.username,
                query=UsageRange(start, end, period, node_id, group_by_node),
            )

    async def get_admin_usage_by_id(
        self, db: AsyncSession, admin_id: int, admin: AdminDetails, query: AdminUsageQuery
    ) -> SubscriptionUsageStatsList:
        db_admin = await self.boundary.get_validated_admin_by_id(db, admin_id)
        await self._ensure_owner_target_access(db_admin, admin)
        return await self._get_admin_usage(
            db,
            db_admin,
            admin,
            start=query.start,
            end=query.end,
            period=query.period,
            node_id=query.node_id,
            group_by_node=query.group_by_node,
        )

    async def bulk_remove_admins(
        self, db: AsyncSession, bulk_admins: BulkAdminSelection, admin: AdminDetails
    ) -> RemoveAdminsResponse:
        """Remove multiple admins by ID."""
        port = SQLAccountBatch(db, admin.username)
        async with self._account_errors():
            usernames = await delete_selected(port, list(bulk_admins.ids), actor(admin))
        return RemoveAdminsResponse(admins=usernames, count=len(usernames))

    async def bulk_set_admins_disabled(
        self, db: AsyncSession, bulk_admins: BulkAdminSelection, current_admin: AdminDetails, *, is_disabled: bool
    ) -> BulkAdminsActionResponse:
        """Enable or disable selected admins in bulk."""
        port = SQLAccountBatch(db, current_admin.username)
        async with self._account_errors():
            usernames = await set_enabled(
                port, list(bulk_admins.ids), actor(current_admin), current_admin.username, is_disabled=is_disabled
            )
        return BulkAdminsActionResponse(admins=usernames, count=len(usernames))

    async def bulk_reset_admins_usage(
        self, db: AsyncSession, bulk_admins: BulkAdminSelection, admin: AdminDetails
    ) -> BulkAdminsActionResponse:
        """Reset usage for selected admins by ID."""
        port = SQLAccountBatch(db, admin.username)
        async with self._account_errors():
            usernames = await reset_selected(port, list(bulk_admins.ids), actor(admin))
        return BulkAdminsActionResponse(admins=usernames, count=len(usernames))

    async def _bulk_subscription_action(self, db, ids, admin, action) -> BulkAdminsActionResponse:
        port = SQLAccountBatch(db, admin.username)

        async def apply(account_id: int) -> None:
            await action(db, port.record(account_id), admin)

        async with self._account_errors():
            usernames = await run_subscription_action(port, list(ids), actor(admin), apply)
        return BulkAdminsActionResponse(admins=usernames, count=len(usernames))

    async def bulk_disable_all_active_users_for_admins(
        self, db: AsyncSession, bulk_admins: BulkAdminSelection, admin: AdminDetails
    ) -> BulkAdminsActionResponse:
        """Disable all active users under selected admins."""
        return await self._bulk_subscription_action(
            db, bulk_admins.ids, admin, self._disable_all_active_users_for_admin
        )

    async def bulk_activate_all_disabled_users_for_admins(
        self, db: AsyncSession, bulk_admins: BulkAdminSelection, admin: AdminDetails
    ) -> BulkAdminsActionResponse:
        """Activate all disabled users under selected admins."""
        return await self._bulk_subscription_action(
            db, bulk_admins.ids, admin, self._activate_all_disabled_users_for_admin
        )

    async def bulk_remove_all_users_for_admins(
        self, db: AsyncSession, bulk_admins: BulkAdminSelection, admin: AdminDetails
    ) -> BulkAdminsActionResponse:
        """Remove all users under selected admins."""
        return await self._bulk_subscription_action(db, bulk_admins.ids, admin, self._remove_all_users_for_admin)
