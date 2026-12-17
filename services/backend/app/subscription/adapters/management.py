"""Compose subscription account use cases with SQL, scoped API and CLI adapters."""

import asyncio
from dataclasses import dataclass
from datetime import UTC, datetime, datetime as dt, timedelta as td
from functools import partial
from typing import Literal
from uuid import UUID

from fastapi import HTTPException
from pydantic import ValidationError

from app.core_wireguard_deployment.adapters.provisioning import prepare_wireguard_keys
from app.db import AsyncSession
from app.db.crud.admin import get_admin
from app.db.crud.bulk import (
    BulkSubscriptionUpdateConflict,
    count_bulk_datalimit_targets,
    count_bulk_expire_targets,
    count_bulk_proxy_targets,
    get_bulk_user_limit_targets,
    legacy_bulk_scope_contains_core_managed,
    reset_all_subscriptions_data_usage,
    update_users_datalimit,
    update_users_expire,
    update_users_proxy_settings,
)
from app.db.crud.hwid import get_subscription_hwid_count
from app.db.crud.subscription import (
    build_revoked_proxy_settings,
    bulk_reset_subscription_data_usage,
    get_all_subscriptions_usages,
    get_expired_subscriptions,
    get_subscription_count_metric_stats,
    get_subscription_usages,
    get_subscriptions,
    get_subscriptions_agent_stats,
    get_subscriptions_by_uuid_batch,
    get_subscriptions_count_by_admin,
    get_subscriptions_for_status_update,
    get_subscriptions_simple,
    get_subscriptions_sub_update_list,
    lock_admin_quota_row,
    modify_subscription as crud_modify_user,
    remove_expired_subscriptions,
)
from app.db.crud.wireguard import ensure_wireguard_subnet_pools
from app.db.models import Group, Subscription, SubscriptionStatus, SubscriptionTemplate
from app.hwid_policy.adapters import resolve_effective_hwid_settings
from app.models.admin import AdminDetails
from app.models.proxy import ProxyTable
from app.models.settings import HWIDSettings
from app.models.stats import (
    Period,
    SubscriptionCountMetric,
    SubscriptionCountMetricStatsList,
    SubscriptionUsageStatsList,
    validate_user_count_metric_scope,
)
from app.models.subscription_models import (
    BulkOperationDryRunResponse,
    BulkSubscription,
    BulkSubscriptionsActionResponse,
    BulkSubscriptionsApplyTemplate,
    BulkSubscriptionsProxy,
    BulkSubscriptionsSelection,
    ExpiredSubscriptionsQuery,
    ModifySubscriptionByTemplate,
    RemoveSubscriptionsResponse,
    SubscriptionCreate,
    SubscriptionListQuery,
    SubscriptionModify,
    SubscriptionNotificationResponse,
    SubscriptionResponse,
    SubscriptionSimple,
    SubscriptionSimpleListQuery,
    SubscriptionSortField,
    SubscriptionsResponse,
    SubscriptionsSimpleResponse,
    SubscriptionStatusToggle,
    SubscriptionsUsageBreakdownQuery,
    SubscriptionsUsageQuery,
    SubscriptionUpdateChart,
    SubscriptionUpdateChartSegment,
    SubscriptionUpdateChartStat,
    SubscriptionUpdateList,
    SubscriptionUsageQuery,
)
from app.observability.adapters.logging import get_logger
from app.operation.permissions import (
    PermissionDenied,
    apply_template_access,
    enforce_permission,
    enforce_scope,
    get_effective_limits,
    get_scope_admin_id,
    is_scope_all,
)
from app.operator_context.adapters import BaseOperation, OperatorType
from app.reporting_period.domain import fix_datetime_timezone
from app.settings import hwid_settings, subscription_settings
from app.subscription.adapters.bulk_status import SqlAccountStatus, SqlSingleAccountStatus
from app.subscription.adapters.create_account import SqlCreateAccount
from app.subscription.adapters.delivery_runtime import (
    node_payload_signature,
    remove_subscriptions as sync_remove_subscriptions,
    sync_subscription,
    sync_subscriptions,
)
from app.subscription.adapters.limit_messages import limit_message
from app.subscription.adapters.modify_account import SqlModifyAccount, notify_template_update
from app.subscription.adapters.recorded_usage_reset import SqlRecordedUsageReset
from app.subscription.adapters.selected_accounts import SqlSelectedAccounts
from app.subscription.adapters.single_lifecycle import SqlSingleLifecycle
from app.subscription.application.bulk_status import toggle_account, toggle_accounts
from app.subscription.application.create_account import create_account
from app.subscription.application.modify_account import NodeSignature, apply_prepared, modify_account, prepare_patch
from app.subscription.application.quotas import enforce_write_limits
from app.subscription.application.selected_accounts import remove_accounts, reset_accounts, rotate_accounts
from app.subscription.application.single_lifecycle import reissue_account, remove_account
from app.subscription.application.usage_reset import reset_recorded_usage
from app.subscription.application.usage_scope import UsageFilterForbidden, usage_admins, usage_node_scope
from app.subscription.domain.device import DeviceBounds, DeviceBoundsViolation, device_limit
from app.subscription.domain.entitlement import is_core_managed
from app.subscription.domain.feed_statistics import FeedCount, summarize_feed
from app.subscription.domain.status_changes import CorePolicyRequired, require_policy_authority
from app.subscription.domain.write_limits import (
    FeatureForbidden,
    LimitViolation,
    PatchLimitFacts,
    WriteDraft,
    plan_patch_limits,
)
from app.subscription.public_url import issue_public_subscription_url
from config import usage_settings


def _has_permission(admin: AdminDetails, resource: str, action: str) -> bool:
    """Return True if admin has the given resource+action permission (no scope check)."""
    try:
        enforce_permission(admin, resource, action)
        return True
    except PermissionDenied:
        return False


async def _resolve_subscriptions_usage_admins_filter(
    operation: BaseOperation,
    admin: AdminDetails,
    requested_admins: list[str] | None,
) -> list[str] | None:
    """Resolve owner filters using the selected resource's read scope."""
    try:
        return usage_admins(
            requested_admins, actor=admin.username, all_subscriptions=is_scope_all(admin, "subscriptions", "read"),
        )
    except UsageFilterForbidden:
        await operation.raise_error(message="You're not allowed", code=403)


logger = get_logger("subscription-operation")

@dataclass(frozen=True)
class TemplatePatch:
    account: Subscription
    draft: SubscriptionModify
    groups: list[Group] | None
    original_status: SubscriptionStatus
    emit_reset_status: bool



async def _locked_owner_count(db: AsyncSession, admin_id: int) -> int:
    await lock_admin_quota_row(db, admin_id)
    return await get_subscriptions_count_by_admin(db, admin_id)


async def _validate_subscription_write(
    db: AsyncSession, admin_id: int, draft: WriteDraft, limits, check_count: bool, reference: dt | None, fail,
) -> None:
    try:
        await enforce_write_limits(
            draft, limits, check_count=check_count, locked_count=partial(_locked_owner_count, db, admin_id),
            to_time=fix_datetime_timezone, clock=lambda: datetime.now(UTC), reference=reference,
        )
    except LimitViolation as error:
        await fail(message=limit_message(error), code=400, db=db)
    except FeatureForbidden as error:
        await fail(message=f"{error} is not allowed for your role", code=403, db=db)


class SubscriptionManagementOperation(BaseOperation):
    @staticmethod
    def _require_core_policy_context(db_user: Subscription, *, core_policy: bool = False) -> None:
        """Core-created VPN policy is fenced; legacy admin calls must not override it.

        The only caller passing `core_policy=True` is the UUID policy route after
        scoped service-key authentication. Old numeric/username APIs cannot
        grant themselves Core policy authority via a request body.
        """
        try:
            require_policy_authority(managed=is_core_managed(db_user), core_policy=core_policy)
        except CorePolicyRequired:
            raise HTTPException(
                status_code=403,
                detail="Core-managed subscription policy must be updated through VPN Core",
            )

    @staticmethod
    def _is_non_blocking_sync_operator(operator_type: OperatorType) -> bool:
        return operator_type in (OperatorType.API, OperatorType.WEB)

    @staticmethod
    def _resolve_effective_hwid_limit(
        hwid_limit: int | None,
        effective_hwid_conf: HWIDSettings | None,
    ) -> int | None:
        return device_limit(hwid_limit, effective_hwid_conf)

    @staticmethod
    def _apply_explicit_null_hwid_limit(db_user: Subscription, modified_user: SubscriptionModify) -> None:
        if "hwid_limit" in modified_user.model_fields_set and modified_user.hwid_limit is None:
            db_user.hwid_limit = None

    @staticmethod
    def _format_validation_errors(error: ValidationError) -> str:
        return "; ".join(
            [f"{'.'.join(str(loc_part) for loc_part in err['loc'])}: {err['msg']}" for err in error.errors()]
        )

    @staticmethod
    async def generate_subscription_url(user: SubscriptionNotificationResponse | Subscription, db_user: Subscription):
        """Mint a link from the loaded ORM row, never through a second DB session.

        In addition to avoiding an N+1, this protects asyncpg from cross-loop
        checkout in a multi-threaded TestClient and keeps URLs consistent with
        the request's committed access generation and nonce.
        """
        if user.uuid != db_user.uuid:
            raise ValueError("Subscription UUID differs from loaded access identity")
        settings = await subscription_settings()
        return await issue_public_subscription_url(db_user, url_prefix=settings.url_prefix)

    async def validate_subscription(
        self, db_user: Subscription, include_subscription_url: bool = True
    ) -> SubscriptionNotificationResponse:
        lifetime_used_traffic = db_user.lifetime_used_traffic
        group_ids = list(db_user.group_ids or [])
        group_names = list(db_user.group_names or [])
        user = SubscriptionNotificationResponse.model_validate(db_user)
        user.lifetime_used_traffic = lifetime_used_traffic
        user.group_ids = group_ids
        user.group_names = group_names
        if include_subscription_url:
            user.subscription_url = await self.generate_subscription_url(user, db_user)
        return user

    async def update_subscription(
        self, db_user: Subscription, include_subscription_url: bool = True
    ) -> SubscriptionNotificationResponse:
        await sync_subscription(db_user)

        user = await self.validate_subscription(
            db_user,
            include_subscription_url=include_subscription_url,
        )
        return user

    async def _prepare_subscription_proxy_settings(
        self,
        db: AsyncSession,
        groups: list,
        proxy_settings: ProxyTable,
        *,
        exclude_subscription_uuid: UUID | None = None,
    ) -> ProxyTable:
        try:
            return await prepare_wireguard_keys(
                db,
                proxy_settings,
                groups,
                exclude_subscription_uuid=exclude_subscription_uuid,
            )
        except ValueError as exc:
            await self.raise_error(message=str(exc), code=400, db=db)

    async def _prepare_revoked_proxy_settings(self, db: AsyncSession, db_user: Subscription) -> ProxyTable:
        groups = db_user.__dict__.get("groups")
        if groups is None:
            groups = await db_user.awaitable_attrs.groups

        return await self._prepare_subscription_proxy_settings(
            db,
            groups,
            ProxyTable.model_validate(build_revoked_proxy_settings(db_user)),
            exclude_subscription_uuid=db_user.uuid,
        )

    async def _get_validated_template_with_access(
        self, db: AsyncSession, template_id: int, admin: AdminDetails
    ) -> SubscriptionTemplate:
        """Fetch a user template and verify the admin is allowed to access it via allowed_template_ids."""
        allowed = apply_template_access(admin, [template_id])
        if allowed is not None and template_id not in allowed:
            await self.raise_error("Subscription Template not found", 404)
        return await self.get_validated_subscription_template(db, template_id)

    async def _enforce_subscription_limits(
        self,
        db: AsyncSession,
        admin: AdminDetails,
        *,
        data_limit: int | None = None,
        expire: dt | int | None = None,
        status: SubscriptionStatus | None = None,
        on_hold_expire_duration: int | None = None,
        on_hold_timeout: dt | int | None = None,
        hwid_limit: int | None = None,
        data_limit_reset_strategy=None,
        next_plan=None,
        check_max_users: bool = False,
        require_finite_data_limit: bool = True,
        require_finite_expire: bool = True,
        require_finite_on_hold_timeout: bool = True,
        require_finite_hwid_limit: bool = True,
        reference_time: dt | None = None,
    ) -> None:
        """Enforce role-level limits and feature flags. No-op for owner."""
        if admin.is_owner:
            return

        limits = get_effective_limits(admin)
        features = admin.role.features if admin.role else None
        draft = WriteDraft(
            data=data_limit, expire=expire, on_hold=getattr(status, "value", status) == SubscriptionStatus.on_hold.value,
            hold_duration=on_hold_expire_duration, hold_timeout=on_hold_timeout, devices=hwid_limit,
            finite_data=require_finite_data_limit, finite_expire=require_finite_expire,
            finite_timeout=require_finite_on_hold_timeout, finite_devices=require_finite_hwid_limit,
            forbidden_reset=(features is not None and not features.can_use_reset_strategy
                             and data_limit_reset_strategy is not None
                             and getattr(data_limit_reset_strategy, "value", str(data_limit_reset_strategy)) != "no_reset"),
            forbidden_plan=features is not None and not features.can_use_next_plan and next_plan is not None,
        )

        await _validate_subscription_write(db, admin.id, draft, limits, check_max_users, reference_time, self.raise_error)

    async def _enforce_manual_subscription_write_access(self, admin: AdminDetails, db: AsyncSession) -> None:
        if admin.is_owner or admin.role is None:
            return
        if admin.role.access.require_template:
            await self.raise_error(message="Manual user create/modify is not allowed for your role", code=403, db=db)

    async def create_subscription(
        self, db: AsyncSession, new_user: SubscriptionCreate, admin: AdminDetails, *, skip_role_limits: bool = False
    ) -> SubscriptionResponse:
        port = SqlCreateAccount(db, new_user, admin, self, read_hwid=hwid_settings)
        try:
            return await create_account(port, skip_role_limits=skip_role_limits)
        except DeviceBoundsViolation as exc:
            await self.raise_error(message=str(exc), code=400, db=db)


    async def _prepare_modified_subscription(
        self,
        db: AsyncSession,
        db_user: Subscription,
        modified_user: SubscriptionModify,
        admin: AdminDetails,
        *,
        skip_role_limits: bool = False,
    ):
        return await prepare_patch(
            resolve_device_bounds=partial(self._patch_devices, modified_user, admin),
            require_device_capacity=partial(self._require_patch_device_capacity, db, db_user),
            enforce_role_limits=partial(self._enforce_patch_role_limits, db, db_user, modified_user, admin),
            check_device_bounds=partial(self._check_patch_device_bounds, db),
            validate_groups=partial(self._validate_patch_groups, db, db_user, modified_user, admin),
            validate_plan=partial(self._validate_patch_plan, db, modified_user, admin),
            prepare_proxy=partial(self._prepare_patch_proxy, db, db_user, modified_user),
            skip_role_limits=skip_role_limits,
        )

    async def _patch_devices(
        self, draft: SubscriptionModify, admin: AdminDetails,
    ) -> tuple[bool, int | None, DeviceBounds | None]:
        if "hwid_limit" not in draft.model_fields_set:
            return False, draft.hwid_limit, None
        global_settings = await hwid_settings()
        effective = resolve_effective_hwid_settings(global_settings, admin.role.hwid if admin.role is not None else None)
        limit = self._resolve_effective_hwid_limit(draft.hwid_limit, effective)
        bounds = DeviceBounds(limit, effective.min_limit, effective.max_limit, admin.is_owner) if effective is not None else None
        return True, limit, bounds

    async def _require_patch_device_capacity(self, db: AsyncSession, account: Subscription, limit: int) -> None:
        current = await get_subscription_hwid_count(db, account.uuid)
        if current > limit:
            await self.raise_error(
                message=f"Cannot lower HWID limit below current device count ({current}). Remove devices first.",
                code=400, db=db,
            )

    async def _check_patch_device_bounds(self, db: AsyncSession, bounds: DeviceBounds) -> None:
        try:
            bounds.check()
        except DeviceBoundsViolation as exc:
            await self.raise_error(message=str(exc), code=400, db=db)

    async def _enforce_patch_role_limits(
        self, db: AsyncSession, account: Subscription, draft: SubscriptionModify, admin: AdminDetails, limit: int | None,
    ) -> None:
        plan = plan_patch_limits(self._patch_limit_facts(draft, account))
        await self._enforce_subscription_limits(
            db, admin, data_limit=draft.data_limit, expire=plan.expiry,
            status=draft.status if draft.status is not None else account.status,
            on_hold_expire_duration=plan.hold_duration, on_hold_timeout=draft.on_hold_timeout,
            hwid_limit=limit, data_limit_reset_strategy=draft.data_limit_reset_strategy, next_plan=draft.next_plan,
            require_finite_data_limit=plan.require_data, require_finite_expire=plan.require_expiry,
            require_finite_on_hold_timeout=plan.require_timeout, require_finite_hwid_limit=plan.require_devices,
        )

    @staticmethod
    def _patch_limit_facts(draft: SubscriptionModify, account: Subscription) -> PatchLimitFacts:
        status = getattr(draft.status, "value", draft.status)
        return PatchLimitFacts(
            fields=frozenset(draft.model_fields_set), data=draft.data_limit, status=status,
            expiry=draft.expire, hold_duration=draft.on_hold_expire_duration,
            current_expiry=account.expire if status == "active" and draft.expire is None else None,
            current_hold_duration=(
                account.on_hold_expire_duration if status == "on_hold" and draft.on_hold_expire_duration is None else None
            ),
        )

    async def _validate_patch_groups(
        self, db: AsyncSession, account: Subscription, draft: SubscriptionModify, admin: AdminDetails,
    ):
        if draft.group_ids is None:
            return None
        return await self.validate_all_groups(db, draft, admin, existing_group_ids={group.id for group in account.groups})

    async def _validate_patch_plan(self, db: AsyncSession, draft: SubscriptionModify, admin: AdminDetails) -> None:
        if draft.next_plan is not None and draft.next_plan.subscription_template_id is not None:
            await self._get_validated_template_with_access(db, draft.next_plan.subscription_template_id, admin)

    async def _prepare_patch_proxy(self, db: AsyncSession, account: Subscription, draft: SubscriptionModify, groups) -> None:
        effective_groups = groups if groups is not None else account.groups
        current = ProxyTable.model_validate(account.proxy_settings)
        current_data = current.dict()
        candidate = ProxyTable.model_validate(draft.proxy_settings.dict() if draft.proxy_settings is not None else current_data)
        # Peer IPs remain pool-managed even if the request supplies replacement values.
        candidate.wireguard.peer_ips = list(current.wireguard.peer_ips or [])
        prepared = await self._prepare_subscription_proxy_settings(
            db, effective_groups, candidate, exclude_subscription_uuid=account.uuid,
        )
        if draft.proxy_settings is not None or prepared.dict() != current_data:
            draft.proxy_settings = prepared


    async def _apply_modified_subscription(
        self,
        db: AsyncSession,
        db_user: Subscription,
        modified_user: SubscriptionModify,
        admin: AdminDetails,
        *,
        validated_groups=None,
        before: NodeSignature | None = None,
        core_policy: bool = False,
    ) -> SubscriptionNotificationResponse:
        port = SqlModifyAccount(
            db, db_user, modified_user, admin, self, write=crud_modify_user,
            signature=node_payload_signature, groups=validated_groups,
        )
        return await apply_prepared(port, before=before, core_policy=core_policy)

    async def _set_subscription_disabled(
        self,
        db: AsyncSession,
        db_user: Subscription,
        toggle: SubscriptionStatusToggle,
        admin: AdminDetails,
    ) -> SubscriptionResponse:
        port = SqlSingleAccountStatus(db, db_user, admin, self.validate_subscription)
        try:
            return await toggle_account(port, disabled=toggle.disabled, clock=lambda: dt.now(UTC))
        except CorePolicyRequired:
            raise HTTPException(403, "Core-managed subscription policy must be updated through VPN Core") from None

    async def _modify_subscription(
        self,
        db: AsyncSession,
        db_user: Subscription,
        modified_user: SubscriptionModify,
        admin: AdminDetails,
        *,
        skip_role_limits: bool = False,
        core_policy: bool = False,
    ) -> SubscriptionNotificationResponse:
        port = SqlModifyAccount(db, db_user, modified_user, admin, self, write=crud_modify_user, signature=node_payload_signature)
        return await modify_account(port, skip_role_limits=skip_role_limits, core_policy=core_policy)


    async def modify_subscription_by_uuid(
        self,
        db: AsyncSession,
        subscription_uuid: UUID,
        modified_user: SubscriptionModify,
        admin: AdminDetails,
        *,
        core_policy: bool = False,
    ) -> SubscriptionResponse:
        db_user = await self.get_validated_subscription_by_uuid(db, subscription_uuid, admin, scope_action="update")
        return await self._modify_subscription(db, db_user, modified_user, admin, core_policy=core_policy)

    async def set_subscription_disabled_by_uuid(
        self, db: AsyncSession, subscription_uuid: UUID, toggle: SubscriptionStatusToggle, admin: AdminDetails
    ) -> SubscriptionResponse:
        db_user = await self.get_validated_subscription_by_uuid(db, subscription_uuid, admin, scope_action="update")
        return await self._set_subscription_disabled(db, db_user, toggle, admin)

    def _single_lifecycle(self, db: AsyncSession, db_user: Subscription, admin: AdminDetails) -> SqlSingleLifecycle:
        return SqlSingleLifecycle(
            db, db_user, admin, project=self.validate_subscription,
            prepare_revoked=self._prepare_revoked_proxy_settings,
        )

    async def _remove_subscription(self, db: AsyncSession, db_user: Subscription, admin: AdminDetails) -> dict:
        await remove_account(self._single_lifecycle(db, db_user, admin))
        return {}

    async def remove_subscription_by_uuid(self, db: AsyncSession, subscription_uuid: UUID, admin: AdminDetails):
        db_user = await self.get_validated_subscription_by_uuid(db, subscription_uuid, admin, scope_action="delete")
        return await self._remove_subscription(db, db_user, admin)

    async def _get_validated_subscriptions_by_uuids(
        self,
        db: AsyncSession,
        subscription_uuids: list[UUID] | set[UUID],
        admin: AdminDetails,
        *,
        load_admin: bool = True,
        load_next_plan: bool = True,
        load_usage_logs: bool = True,
        load_groups: bool = True,
        load_admin_role: bool = False,
        scope_action: str = "read",
        lock_status: bool = False,
    ) -> list[Subscription]:
        """Validate the entire selection against scope, optionally locking status writes."""
        if not subscription_uuids:
            return []
        ids = list(subscription_uuids)
        owner = get_scope_admin_id(admin, "subscriptions", scope_action)
        if lock_status:
            users = await get_subscriptions_for_status_update(db, ids, admin_id=owner)
        else:
            users = await self._read_selected_accounts(db, ids, owner, load_admin_role, load_usage_logs)
        if set(ids) - {user.uuid for user in users}:
            await self.raise_error(message="Subscription not found", code=404)
        return users

    @staticmethod
    async def _read_selected_accounts(
        db: AsyncSession, ids: list[UUID], owner: int | None, roles: bool, usage_logs: bool,
    ) -> list[Subscription]:
        query = SubscriptionListQuery(uuids=ids, admin_ids=[owner] if owner is not None else None, limit=len(ids))
        return await get_subscriptions(
            db, query=query, load_admin_role=roles, load_usage_logs=usage_logs,
            load_lifetime_used_traffic=not usage_logs,
        )

    @staticmethod
    def _build_bulk_action_response(
        users: list[Subscription | SubscriptionNotificationResponse],
    ) -> BulkSubscriptionsActionResponse:
        """Summarize the users returned by a completed bulk action."""
        uuids = [user.uuid for user in users]
        return BulkSubscriptionsActionResponse(uuids=uuids, count=len(uuids))

    async def _load_subscriptions_by_uuids(
        self, db: AsyncSession, subscription_uuids: list[UUID]
    ) -> list[Subscription]:
        """Refresh bulk results and node-sync relationships without materializing reset history."""
        return await get_subscriptions_by_uuid_batch(
            db,
            subscription_uuids,
            load_admin_role=True,
            load_group_inbounds=True,
            load_usage_logs=False,
            load_lifetime_used_traffic=True,
            populate_existing=True,
        )

    async def _reset_subscription_data_usage(
        self,
        db: AsyncSession,
        db_user: Subscription,
        admin: AdminDetails,
        *,
        clean_chart_data: bool | None = None,
        emit_status_change_notification: bool = True,
        core_policy: bool = False,
        operation_uuid: UUID | None = None,
    ):
        port = SqlRecordedUsageReset(
            db, db_user, admin, clean_chart_data=clean_chart_data,
            require=self._require_core_policy_context, project=self.validate_subscription,
        )
        return await reset_recorded_usage(
            port, operation_uuid, core_policy=core_policy, emit_status_change=emit_status_change_notification,
        )

    async def reset_subscription_data_usage_by_uuid(
        self,
        db: AsyncSession,
        subscription_uuid: UUID,
        admin: AdminDetails,
        *,
        core_policy: bool = False,
        operation_uuid: UUID | None = None,
    ):
        rows = await get_subscriptions_for_status_update(
            db, [subscription_uuid], admin_id=get_scope_admin_id(admin, "subscriptions", "reset_usage")
        )
        if not rows:
            await self.raise_error(message="Subscription not found", code=404)
        return await self._reset_subscription_data_usage(
            db, rows[0], admin, core_policy=core_policy, operation_uuid=operation_uuid
        )

    async def _revoke_subscription_sub(
        self, db: AsyncSession, db_user: Subscription, admin: AdminDetails
    ) -> SubscriptionResponse:
        return await reissue_account(self._single_lifecycle(db, db_user, admin))

    async def revoke_subscription_sub_by_uuid(
        self, db: AsyncSession, subscription_uuid: UUID, admin: AdminDetails
    ) -> SubscriptionResponse:
        rows = await get_subscriptions_for_status_update(
            db, [subscription_uuid], admin_id=get_scope_admin_id(admin, "subscriptions", "revoke_sub")
        )
        if not rows:
            await self.raise_error(message="Subscription not found", code=404)
        return await self._revoke_subscription_sub(db, rows[0], admin)

    def _selected_accounts(self, db: AsyncSession, admin: AdminDetails) -> SqlSelectedAccounts:
        return SqlSelectedAccounts(db, admin, select_visible=self._get_validated_subscriptions_by_uuids,
                                   project=self.validate_subscription, rotated_settings=self._prepare_revoked_proxy_settings)

    async def bulk_remove_subscriptions(
        self, db: AsyncSession, bulk_users: BulkSubscriptionsSelection, admin: AdminDetails
    ) -> RemoveSubscriptionsResponse:
        ids = await remove_accounts(self._selected_accounts(db, admin), bulk_users.uuids)
        return RemoveSubscriptionsResponse(uuids=ids, count=len(ids))

    async def bulk_reset_subscription_data_usage(
        self, db: AsyncSession, bulk_users: BulkSubscriptionsSelection, admin: AdminDetails, *, core_policy: bool = False,
    ) -> BulkSubscriptionsActionResponse:
        try:
            ids = await reset_accounts(self._selected_accounts(db, admin), bulk_users.uuids, core_policy=core_policy)
        except CorePolicyRequired:
            raise HTTPException(403, "Core-managed subscription policy must be updated through VPN Core") from None
        return BulkSubscriptionsActionResponse(uuids=ids, count=len(ids))

    async def bulk_revoke_subscription_sub(
        self, db: AsyncSession, bulk_users: BulkSubscriptionsSelection, admin: AdminDetails,
    ) -> BulkSubscriptionsActionResponse:
        ids = await rotate_accounts(self._selected_accounts(db, admin), bulk_users.uuids)
        return BulkSubscriptionsActionResponse(uuids=ids, count=len(ids))

    async def _toggle_selected_accounts(
        self, db: AsyncSession, bulk: BulkSubscriptionsSelection, admin: AdminDetails, *, disabled: bool, core_policy: bool,
    ) -> BulkSubscriptionsActionResponse:
        store = SqlAccountStatus(
            db, admin, select_visible=self._get_validated_subscriptions_by_uuids,
            reload=self._load_subscriptions_by_uuids, project=self.validate_subscription,
        )
        try:
            ids = await toggle_accounts(store, bulk.uuids, disabled=disabled, core_policy=core_policy, clock=lambda: dt.now(UTC))
        except CorePolicyRequired:
            raise HTTPException(403, "Core-managed subscription policy must be updated through VPN Core") from None
        return BulkSubscriptionsActionResponse(uuids=ids, count=len(ids))

    async def bulk_disable_subscriptions(
        self, db: AsyncSession, bulk_users: BulkSubscriptionsSelection, admin: AdminDetails, *, core_policy: bool = False,
    ) -> BulkSubscriptionsActionResponse:
        return await self._toggle_selected_accounts(db, bulk_users, admin, disabled=True, core_policy=core_policy)

    async def bulk_enable_subscriptions(
        self, db: AsyncSession, bulk_users: BulkSubscriptionsSelection, admin: AdminDetails, *, core_policy: bool = False,
    ) -> BulkSubscriptionsActionResponse:
        return await self._toggle_selected_accounts(db, bulk_users, admin, disabled=False, core_policy=core_policy)

    async def reset_subscriptions_data_usage(self, db: AsyncSession, admin: AdminDetails):
        """Reset all users data usage — requires scope=all, resets every user."""
        await reset_all_subscriptions_data_usage(
            db=db,
            admin=None,  # None = all admins, not filtered by owner
            clean_chart_data=usage_settings.reset_user_usage_clean_chart_data,
        )

    async def _get_subscription_usage(
        self,
        db: AsyncSession,
        db_user: Subscription,
        admin: AdminDetails,
        start: dt | None = None,
        end: dt | None = None,
        period: Period = Period.hour,
        node_id: int | None = None,
        group_by_node: bool = False,
    ) -> SubscriptionUsageStatsList:
        start, end = await self.validate_dates(start, end, True)

        if not _has_permission(admin, "nodes", "stats"):
            node_id = None
            group_by_node = False

        return await get_subscription_usages(
            db, db_user.uuid, start, end, period, node_id=node_id, group_by_node=group_by_node
        )

    async def get_subscription_usage_by_uuid(
        self,
        db: AsyncSession,
        subscription_uuid: UUID,
        admin: AdminDetails,
        query: SubscriptionUsageQuery,
    ) -> SubscriptionUsageStatsList:
        db_user = await self.get_validated_subscription_by_uuid(db, subscription_uuid, admin)
        return await self._get_subscription_usage(
            db,
            db_user,
            admin,
            query.start,
            query.end,
            query.period,
            query.node_id,
            query.group_by_node,
        )

    async def get_subscription_by_uuid(
        self, db: AsyncSession, subscription_uuid: UUID, admin: AdminDetails
    ) -> SubscriptionNotificationResponse:
        db_user = await self.get_validated_subscription_by_uuid(
            db,
            subscription_uuid,
            admin,
            load_usage_logs=False,
            join_groups=True,
            load_lifetime_used_traffic=True,
        )
        return await self.validate_subscription(db_user)

    async def get_subscriptions(
        self,
        db: AsyncSession,
        admin: AdminDetails,
        query: SubscriptionListQuery,
    ) -> SubscriptionsResponse:
        """Get subscriptions within the administrator's authorized scope."""
        query, hwids = await self._subscription_list_scope(admin, query)
        users, count = await get_subscriptions(
            db=db, query=query, return_with_count=True, load_usage_logs=False,
            load_lifetime_used_traffic=True, load_hwid_count=hwids,
        )
        if query.load_sub:
            await self._attach_list_urls(users)
        return SubscriptionsResponse(users=users, total=count)

    async def _subscription_list_scope(
        self, admin: AdminDetails, query: SubscriptionListQuery,
    ) -> tuple[SubscriptionListQuery, bool]:
        try:
            enforce_permission(admin, "subscriptions", "read")
        except PermissionDenied as exc:
            await self.raise_error(message=str(exc), code=403)
        if get_scope_admin_id(admin, "subscriptions", "read") is not None:
            query = query.model_copy(update={"owner": [admin.username], "admin_ids": None})
        hwids = _has_permission(admin, "hwids", "read")
        if not hwids and any(option.field == SubscriptionSortField.hwid_count for option in query.sort):
            visible = [option for option in query.sort if option.field != SubscriptionSortField.hwid_count]
            query = query.model_copy(update={"sort": visible})
        return query, hwids

    async def _attach_list_urls(self, users: list[Subscription]) -> None:
        links = await asyncio.gather(*(self.generate_subscription_url(user, user) for user in users))
        for user, url in zip(users, links):
            user.subscription_url = url

    async def get_subscriptions_simple(
        self,
        db: AsyncSession,
        admin: AdminDetails,
        query: SubscriptionSimpleListQuery,
    ) -> SubscriptionsSimpleResponse:
        """Get UUID-only lightweight subscription list."""
        scope_admin_id = get_scope_admin_id(admin, "subscriptions", "read_simple")
        admin_filter = (
            None
            if scope_admin_id is None
            else await get_admin(db, admin.username, load_users=False, load_usage_logs=False)
        )

        # Call CRUD function
        rows, total = await get_subscriptions_simple(
            db=db,
            query=query,
            admin=admin_filter,
        )

        # Convert tuples to Pydantic models
        subscriptions = [SubscriptionSimple(uuid=row[0]) for row in rows]

        return SubscriptionsSimpleResponse(subscriptions=subscriptions, total=total)

    async def get_subscriptions_usage(
        self,
        db: AsyncSession,
        admin: AdminDetails,
        query: SubscriptionsUsageBreakdownQuery,
    ) -> SubscriptionUsageStatsList:
        """Get traffic history in the selected authorized scope."""
        start, end = await self.validate_dates(query.start, query.end, True)
        if query.group_by_node and query.group_by_admin:
            await self.raise_error(message="group_by_node and group_by_admin can't be used together", code=400)
        node_id, core_id, group_by_node = usage_node_scope(
            query.node_id, query.core_id, query.group_by_node, can_use_stats=_has_permission(admin, "nodes", "stats"),
        )
        owners = await _resolve_subscriptions_usage_admins_filter(self, admin, query.owner)
        return await get_all_subscriptions_usages(
            db=db, start=start, end=end, period=query.period, admins=owners, node_id=node_id, core_id=core_id,
            group_by_node=group_by_node, group_by_admin=query.group_by_admin,
        )

    async def get_subscriptions_count_metric(
        self, db: AsyncSession, admin: AdminDetails, metric: SubscriptionCountMetric, query: SubscriptionsUsageQuery,
    ) -> SubscriptionCountMetricStatsList:
        """Get a single distinct-count metric in the selected authorized scope."""
        start, end = await self.validate_dates(query.start, query.end, True)
        node_id, _, group_by_node = usage_node_scope(
            query.node_id, None, query.group_by_node, can_use_stats=_has_permission(admin, "nodes", "stats"),
        )
        try:
            validate_user_count_metric_scope(metric, node_id=node_id, group_by_node=group_by_node)
        except ValueError as exc:
            await self.raise_error(message=str(exc), code=400)
        owners = await _resolve_subscriptions_usage_admins_filter(self, admin, query.owner)
        return await get_subscription_count_metric_stats(
            db=db, admins=owners, start=start, end=end, period=query.period, metric=metric,
            node_id=node_id, group_by_node=group_by_node,
        )

    @staticmethod
    async def remove_subscriptions_logger(users: list[str], by: str):
        for user in users:
            logger.info(f'Subscription "{user}" deleted by admin "{by}"')

    async def get_expired_subscriptions(
        self,
        db: AsyncSession,
        query: ExpiredSubscriptionsQuery,
    ) -> list[str]:
        """
        Get users who match the cleanup target within the specified date range.

        - **target**: `expired` | `limited` | `on_hold` | `disabled` | `inactive`
        - **expired_after** / **expired_before** UTC datetime (optional)
        - For `expired`: filters by expiration date.
        - For `limited` / `on_hold` / `disabled`: filters by last_status_change.
        - For `inactive`: filters by last activity (online_at, or created_at if never online).
        - If both dates are omitted, returns all users matching target.
        """

        expired_after, expired_before = await self.validate_dates(query.expired_after, query.expired_before, False)
        if query.admin_username:
            admin_id = (await self.get_validated_admin(db, query.admin_username)).id
        else:
            admin_id = None
        users = await get_expired_subscriptions(
            db,
            query=query.model_copy(update={"expired_after": expired_after, "expired_before": expired_before}),
            admin_id=admin_id,
        )
        return [str(row.uuid) for row in users]

    async def delete_expired_subscriptions(
        self,
        db: AsyncSession,
        admin: AdminDetails,
        query: ExpiredSubscriptionsQuery,
    ) -> RemoveSubscriptionsResponse:
        """
        Delete users who match the cleanup target within the specified date range.

        - **target**: `expired` | `limited` | `on_hold` | `disabled` | `inactive`
        - **expired_after** / **expired_before** UTC datetime (optional)
        - For `expired`: filters by expiration date.
        - For `limited` / `on_hold` / `disabled`: filters by last_status_change.
        - For `inactive`: filters by last activity (online_at, or created_at if never online).
        - **dry_run**: if true, returns the list of users that would be deleted without deleting them.
        """

        expired_after, expired_before = await self.validate_dates(query.expired_after, query.expired_before, False)

        if query.admin_username:
            admin_id = (await self.get_validated_admin(db, query.admin_username)).id
        else:
            admin_id = None
        uuid_list, node_users = await remove_expired_subscriptions(
            db,
            expired_after,
            expired_before,
            admin_id,
            target=query.target,
            dry_run=query.dry_run,
        )
        if not query.dry_run:
            # Active and on_hold users are still on the nodes (the inactive target includes them).
            await sync_remove_subscriptions(node_users)
            await self.remove_subscriptions_logger(users=[str(u) for u in uuid_list], by=admin.username)

        return RemoveSubscriptionsResponse(uuids=uuid_list, count=len(uuid_list))

    @staticmethod
    def load_base_subscription_args(template: SubscriptionTemplate) -> dict:
        return {
            "data_limit": template.data_limit, "group_ids": template.group_ids,
            "data_limit_reset_strategy": template.data_limit_reset_strategy, "status": template.status,
            "hwid_limit": template.hwid_limit, "next_plan": None,
            **SubscriptionManagementOperation._template_expiry_args(template),
        }

    @staticmethod
    def _template_expiry_args(template: SubscriptionTemplate) -> dict:
        if template.status == SubscriptionStatus.active:
            duration = template.expire_duration
            return {"expire": dt.now(UTC) + td(seconds=duration) if duration else 0}
        timeout = template.on_hold_timeout
        return {
            "expire": 0, "on_hold_expire_duration": template.expire_duration,
            "on_hold_timeout": dt.now(UTC) + td(seconds=timeout) if timeout else 0,
        }

    @staticmethod
    def apply_settings(
        user_args: SubscriptionCreate | SubscriptionModify, template: SubscriptionTemplate
    ) -> SubscriptionCreate | SubscriptionModify:
        if template.extra_settings:
            method = template.extra_settings.get("method", None)

            if method is not None:
                user_args.proxy_settings.shadowsocks.method = method

        return user_args

    async def _modify_subscription_with_template(
        self,
        db: AsyncSession,
        db_user: Subscription,
        modified_template: ModifySubscriptionByTemplate,
        admin: AdminDetails,
    ) -> SubscriptionResponse:
        self._require_core_policy_context(db_user)
        template = await self._enabled_template(db, modified_template.subscription_template_id, admin)
        patch = await self._prepare_template_patch(db, db_user, template, modified_template.note, admin)
        if template.reset_usages:
            await self._reset_subscription_data_usage(
                db, db_user, admin, emit_status_change_notification=patch.emit_reset_status,
            )
        return await self._apply_modified_subscription(db, db_user, patch.draft, admin, validated_groups=patch.groups)

    async def _enabled_template(self, db: AsyncSession, template_id: int, admin: AdminDetails) -> SubscriptionTemplate:
        template = await self._get_validated_template_with_access(db, template_id, admin)
        if template.is_disabled:
            await self.raise_error("this template is disabled", 403)
        return template

    async def _prepare_template_patch(
        self, db: AsyncSession, account: Subscription, template: SubscriptionTemplate, note: str | None,
        admin: AdminDetails,
    ) -> TemplatePatch:
        original = account.status
        values = self.load_base_subscription_args(template)
        values["proxy_settings"] = account.proxy_settings
        try:
            draft = SubscriptionModify(**values, note=note)
        except ValidationError as error:
            details = "; ".join(f"{e['loc'][0]}: {e['msg']}" for e in error.errors())
            await self.raise_error(message=details, code=400)
        draft = self.apply_settings(draft, template)
        groups = await self._prepare_modified_subscription(db, account, draft, admin, skip_role_limits=True)
        emit_reset_status = not (template.status == SubscriptionStatus.on_hold and original != SubscriptionStatus.active)
        return TemplatePatch(account, draft, groups, original, emit_reset_status)

    async def modify_subscription_with_template_by_uuid(
        self,
        db: AsyncSession,
        subscription_uuid: UUID,
        modified_template: ModifySubscriptionByTemplate,
        admin: AdminDetails,
    ) -> SubscriptionResponse:
        db_user = await self.get_validated_subscription_by_uuid(db, subscription_uuid, admin, scope_action="update")
        return await self._modify_subscription_with_template(db, db_user, modified_template, admin)

    async def bulk_apply_template_to_subscriptions(
        self,
        db: AsyncSession,
        body: BulkSubscriptionsApplyTemplate,
        admin: AdminDetails,
    ) -> BulkSubscriptionsActionResponse:
        selected = await self._get_validated_subscriptions_by_uuids(
            db, body.uuids, admin, load_usage_logs=False, scope_action="update",
        )
        for account in selected:
            self._require_core_policy_context(account)
        template = await self._enabled_template(db, body.subscription_template_id, admin)
        patches = [await self._prepare_template_patch(db, account, template, body.note, admin) for account in selected]
        updated = await self._commit_template_patches(db, patches, reset_usages=template.reset_usages)
        rows = await self._load_subscriptions_by_uuids(db, updated)
        await sync_subscriptions(rows)
        users = [await self.validate_subscription(row) for row in rows]
        self._notify_template_patches(users, patches, admin, reset_usages=template.reset_usages)
        return self._build_bulk_action_response(users)

    async def _commit_template_patches(
        self, db: AsyncSession, patches: list[TemplatePatch], *, reset_usages: bool,
    ) -> list[UUID]:
        try:
            if reset_usages:
                await self._reset_template_patches(db, patches)
            updated = []
            for patch in patches:
                self._apply_explicit_null_hwid_limit(patch.account, patch.draft)
                await crud_modify_user(db, patch.account, patch.draft, groups=patch.groups, commit=False)
                if patch.account.uuid is not None:
                    updated.append(patch.account.uuid)
            await db.commit()
            return updated
        except Exception:
            await db.rollback()
            raise

    @staticmethod
    async def _reset_template_patches(db: AsyncSession, patches: list[TemplatePatch]) -> None:
        # Keep the existing pool-before-subscription lock order used by WireGuard allocation;
        # reset the complete selected set in this same transaction.
        await ensure_wireguard_subnet_pools(db)
        await bulk_reset_subscription_data_usage(
            db, [patch.account for patch in patches],
            clean_chart_data=usage_settings.reset_user_usage_clean_chart_data, commit=False,
        )

    def _notify_template_patches(
        self, users: list[SubscriptionNotificationResponse], patches: list[TemplatePatch],
        admin: AdminDetails, *, reset_usages: bool,
    ) -> None:
        by_uuid = {user.uuid: user for user in users}
        for patch in patches:
            user = by_uuid.get(patch.account.uuid)
            if user is not None:
                notify_template_update(
                    user, admin, previous_status=patch.original_status,
                    reset_usages=reset_usages, emit_reset_status=patch.emit_reset_status,
                )


    async def _prepare_bulk_limit_update(
        self,
        db: AsyncSession,
        bulk_model: BulkSubscription,
        admin: AdminDetails,
        field: Literal["expire", "data_limit"],
    ) -> dict:
        """Check every resulting bound before performing a scoped relative bulk update."""
        if not _has_permission(admin, "subscriptions", "update") or not is_scope_all(admin, "subscriptions", "update"):
            await self.raise_error(message="All-user update permission is required", code=403, db=db)
        await self._enforce_manual_subscription_write_access(admin, db)
        if admin.is_owner:
            return {}
        limits = get_effective_limits(admin)
        minimum, maximum = getattr(limits, f"{field}_min"), getattr(limits, f"{field}_max")
        if minimum is None and maximum is None:
            return {}
        targets = await get_bulk_user_limit_targets(db, bulk_model, field, lock=not bulk_model.dry_run)
        now = datetime.now(UTC)
        await self._validate_bulk_values(db, admin, targets, field, bulk_model.amount, now)
        return {
            "target_ids": [uuid for uuid, _ in targets],
            "minimum": self._bulk_limit_bound(field, minimum, now),
            "maximum": self._bulk_limit_bound(field, maximum, now),
        }

    async def _validate_bulk_values(
        self, db: AsyncSession, admin: AdminDetails, targets, field: str, amount: int, now: dt,
    ) -> None:
        for _, value in targets:
            final = fix_datetime_timezone(value) + td(seconds=amount) if field == "expire" else value + amount
            await self._enforce_subscription_limits(
                db, admin, **{field: final}, require_finite_data_limit=field == "data_limit",
                require_finite_expire=field == "expire", require_finite_on_hold_timeout=False,
                require_finite_hwid_limit=False, reference_time=now,
            )

    @staticmethod
    def _bulk_limit_bound(field: str, threshold: int | None, now: dt) -> int | dt | None:
        return now + td(seconds=threshold) if field == "expire" and threshold is not None else threshold

    async def bulk_modify_expire(self, db: AsyncSession, bulk_model: BulkSubscription, admin: AdminDetails):
        if await legacy_bulk_scope_contains_core_managed(db, bulk_model):
            await self.raise_error("Core-managed subscription policy must be updated through VPN Core", 409)
        """Adjust finite expirations atomically within the actor's role and override limits."""
        constraints = await self._prepare_bulk_limit_update(db, bulk_model, admin, "expire")
        if bulk_model.dry_run:
            n = len(constraints["target_ids"]) if constraints else await count_bulk_expire_targets(db, bulk_model)
            return BulkOperationDryRunResponse(affected_subscriptions=n)
        try:
            users, users_count = await update_users_expire(db, bulk_model, **constraints)
        except BulkSubscriptionUpdateConflict as exc:
            await self.raise_error(message=str(exc), code=409, db=db)
        await sync_subscriptions(users)

        if self.operator_type in (OperatorType.API, OperatorType.WEB):
            return {"detail": f"operation has been successfuly done on {users_count} users"}
        return users_count

    async def bulk_modify_datalimit(self, db: AsyncSession, bulk_model: BulkSubscription, admin: AdminDetails):
        if await legacy_bulk_scope_contains_core_managed(db, bulk_model):
            await self.raise_error("Core-managed subscription policy must be updated through VPN Core", 409)
        """Adjust finite quotas atomically within the actor's role and override limits."""
        constraints = await self._prepare_bulk_limit_update(db, bulk_model, admin, "data_limit")
        if bulk_model.dry_run:
            n = len(constraints["target_ids"]) if constraints else await count_bulk_datalimit_targets(db, bulk_model)
            return BulkOperationDryRunResponse(affected_subscriptions=n)
        try:
            users, users_count = await update_users_datalimit(db, bulk_model, **constraints)
        except BulkSubscriptionUpdateConflict as exc:
            await self.raise_error(message=str(exc), code=409, db=db)
        await sync_subscriptions(users)

        if self.operator_type in (OperatorType.API, OperatorType.WEB):
            return {"detail": f"operation has been successfuly done on {users_count} users"}
        return users_count

    async def bulk_modify_proxy_settings(self, db: AsyncSession, bulk_model: BulkSubscriptionsProxy):
        if await legacy_bulk_scope_contains_core_managed(db, bulk_model):
            await self.raise_error("Core-managed subscription policy must be updated through VPN Core", 409)
        if bulk_model.method is None:
            await self.raise_error(message="No supported proxy settings were provided", code=400, db=db)
        if bulk_model.dry_run:
            n = await count_bulk_proxy_targets(db, bulk_model)
            return BulkOperationDryRunResponse(affected_subscriptions=n)
        users, users_count = await update_users_proxy_settings(db, bulk_model)
        await sync_subscriptions(users)

        if self.operator_type in (OperatorType.API, OperatorType.WEB):
            return {"detail": f"operation has been successfuly done on {users_count} users"}
        return users_count

    async def _get_subscriptions_sub_update_list(
        self, db: AsyncSession, db_user: Subscription, offset: int = 0, limit: int = 10
    ) -> SubscriptionUpdateList:
        user_sub_data, count = await get_subscriptions_sub_update_list(
            db, subscription_uuid=db_user.uuid, offset=offset, limit=limit
        )
        return SubscriptionUpdateList(updates=user_sub_data, count=count)

    async def get_subscriptions_sub_update_list_by_id(
        self, db: AsyncSession, subscription_uuid: UUID, admin: AdminDetails, offset: int = 0, limit: int = 10
    ) -> SubscriptionUpdateList:
        db_user = await self.get_validated_subscription_by_uuid(db, subscription_uuid, admin)
        return await self._get_subscriptions_sub_update_list(db, db_user, offset, limit)

    async def get_subscriptions_sub_update_chart(
        self,
        db: AsyncSession,
        admin: AdminDetails,
        subscription_uuid: UUID | None = None,
        admin_id: int | None = None,
        period: Period = Period.hour,
        start: dt | None = None,
        end: dt | None = None,
    ) -> SubscriptionUpdateChart:
        start, end = await self.validate_dates(start, end, True)
        subscription_uuid, admin_id = await self._subscription_chart_scope(db, admin, subscription_uuid, admin_id)
        rows = await get_subscriptions_agent_stats(
            db, start=start, end=end, period=period, subscription_uuid=subscription_uuid, admin_id=admin_id,
        )
        chart = summarize_feed([
            FeedCount(row.get("agent") or "", int(row.get("count") or 0), row.get("period_start")) for row in rows
        ])
        return SubscriptionUpdateChart(
            total=chart.total, period=period, start=start, end=end,
            segments=[
                SubscriptionUpdateChartSegment(name=segment.name, count=segment.count, percentage=segment.percentage)
                for segment in chart.segments
            ],
            stats=[
                SubscriptionUpdateChartStat(agent=point.agent, count=point.count, period_start=point.start)
                for point in chart.periods
            ],
        )

    async def _subscription_chart_scope(
        self, db: AsyncSession, admin: AdminDetails, subscription_uuid: UUID | None, admin_id: int | None,
    ) -> tuple[UUID | None, int | None]:
        if subscription_uuid is not None:
            subscription = await self.get_validated_subscription_by_uuid(db, subscription_uuid, admin)
            return subscription.uuid, None
        if not admin_id:
            return None, get_scope_admin_id(admin, "subscriptions", "read")
        if admin_id != admin.id:
            try:
                enforce_scope(admin, "subscriptions", "read", admin_id)
                enforce_permission(admin, "admins", "read")
                enforce_scope(admin, "admins", "read", admin_id)
            except PermissionDenied:
                await self.raise_error(message="You're not allowed", code=403)
            await self.get_validated_admin_by_id(db, admin_id)
        return None, admin_id
