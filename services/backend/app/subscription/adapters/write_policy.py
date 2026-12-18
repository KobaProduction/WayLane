"""Subscription writes compose SQL scope, quota and proxy preparation without the operator facade."""

from collections.abc import Awaitable, Callable
from datetime import UTC, datetime as dt
from functools import partial
from typing import Never, Protocol
from uuid import UUID

from fastapi import HTTPException

from app.core_wireguard_deployment.adapters.provisioning import prepare_wireguard_keys
from app.db import AsyncSession
from app.db.crud.group import get_groups_by_ids
from app.db.crud.hwid import get_subscription_hwid_count
from app.db.crud.subscription import get_subscriptions_count_by_admin, lock_admin_quota_row
from app.db.crud.subscription_template import get_subscription_template
from app.db.models import DataLimitResetStrategy, Group, Subscription, SubscriptionStatus, SubscriptionTemplate
from app.hwid_policy.adapters import resolve_effective_hwid_settings
from app.models.admin import AdminDetails
from app.models.admin_role import RoleLimits
from app.models.proxy import ProxyTable
from app.models.settings import HWIDSettings
from app.models.subscription_models import NextPlanModel, SubscriptionModify
from app.operation.permissions import apply_template_access, get_effective_limits
from app.reporting_period.domain import fix_datetime_timezone
from app.subscription.adapters.limit_messages import limit_message
from app.subscription.adapters.scoped_groups import read_scoped_groups
from app.subscription.application.group_selection import GroupSelectionHidden
from app.subscription.application.modify_account import prepare_patch
from app.subscription.application.quotas import enforce_write_limits
from app.subscription.domain.device import DeviceBounds, DeviceBoundsViolation, device_limit
from app.subscription.domain.entitlement import is_core_managed
from app.subscription.domain.status_changes import CorePolicyRequired, require_policy_authority
from app.subscription.domain.write_limits import (
    FeatureForbidden,
    LimitViolation,
    PatchLimitFacts,
    WriteDraft,
    plan_patch_limits,
)


class WriteFailure(Protocol):
    async def __call__(self, message: str, code: int, db: AsyncSession | None = None) -> Never: ...


async def _locked_owner_count(db: AsyncSession, admin_id: int) -> int:
    await lock_admin_quota_row(db, admin_id)
    return await get_subscriptions_count_by_admin(db, admin_id)


async def _validate_subscription_write(
    db: AsyncSession, admin_id: int, draft: WriteDraft, limits: RoleLimits, check_count: bool,
    reference: dt | None, fail: WriteFailure,
) -> None:
    try:
        await enforce_write_limits(
            draft, limits, check_count=check_count, locked_count=partial(_locked_owner_count, db, admin_id),
            to_time=fix_datetime_timezone, clock=lambda: dt.now(UTC), reference=reference,
        )
    except LimitViolation as error:
        await fail(message=limit_message(error), code=400, db=db)
    except FeatureForbidden as error:
        await fail(message=f"{error} is not allowed for your role", code=403, db=db)


def require_core_policy_context(db_user: Subscription, *, core_policy: bool = False) -> None:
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


def apply_explicit_null_hwid_limit(db_user: Subscription, modified_user: SubscriptionModify) -> None:
    if "hwid_limit" in modified_user.model_fields_set and modified_user.hwid_limit is None:
        db_user.hwid_limit = None


class SqlSubscriptionWritePolicy:
    def __init__(self, fail: WriteFailure, *, read_hwid: Callable[[], Awaitable[HWIDSettings]]):
        self.fail = fail
        self.read_hwid = read_hwid

    async def groups(
        self, db: AsyncSession, group_ids: list[int] | None, admin: AdminDetails, *,
        existing_group_ids: set[int] | None = None,
    ) -> list[Group]:
        try:
            return await read_scoped_groups(
                group_ids, admin, existing=existing_group_ids,
                load=partial(get_groups_by_ids, db, load_users=False, load_inbounds=True),
            )
        except GroupSelectionHidden:
            await self.fail("Group not found", 404)

    async def prepare_proxy_settings(
        self,
        db: AsyncSession,
        groups: list[Group],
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
            await self.fail(message=str(exc), code=400, db=db)

    async def template_with_access(
        self, db: AsyncSession, template_id: int, admin: AdminDetails
    ) -> SubscriptionTemplate:
        """Fetch a subscription template and verify the admin is allowed to access it via allowed_template_ids."""
        allowed = apply_template_access(admin, [template_id])
        if allowed is not None and template_id not in allowed:
            await self.fail("Subscription Template not found", 404)
        template = await get_subscription_template(db, template_id)
        if template is None:
            await self.fail("Subscription Template not found", 404)
        return template

    async def enforce_limits(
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
        data_limit_reset_strategy: DataLimitResetStrategy | None = None,
        next_plan: NextPlanModel | None = None,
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

        await _validate_subscription_write(db, admin.id, draft, limits, check_max_users, reference_time, self.fail)

    async def require_manual_access(self, admin: AdminDetails, db: AsyncSession) -> None:
        if admin.is_owner or admin.role is None:
            return
        if admin.role.access.require_template:
            await self.fail(message="Manual user create/modify is not allowed for your role", code=403, db=db)

    async def prepare(
        self,
        db: AsyncSession,
        db_user: Subscription,
        modified_user: SubscriptionModify,
        admin: AdminDetails,
        *,
        skip_role_limits: bool = False,
    ) -> list[Group] | None:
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
        global_settings = await self.read_hwid()
        effective = resolve_effective_hwid_settings(global_settings, admin.role.hwid if admin.role is not None else None)
        limit = device_limit(draft.hwid_limit, effective)
        bounds = DeviceBounds(limit, effective.min_limit, effective.max_limit, admin.is_owner) if effective is not None else None
        return True, limit, bounds

    async def _require_patch_device_capacity(self, db: AsyncSession, account: Subscription, limit: int) -> None:
        current = await get_subscription_hwid_count(db, account.uuid)
        if current > limit:
            await self.fail(
                message=f"Cannot lower HWID limit below current device count ({current}). Remove devices first.",
                code=400, db=db,
            )

    async def _check_patch_device_bounds(self, db: AsyncSession, bounds: DeviceBounds) -> None:
        try:
            bounds.check()
        except DeviceBoundsViolation as exc:
            await self.fail(message=str(exc), code=400, db=db)

    async def _enforce_patch_role_limits(
        self, db: AsyncSession, account: Subscription, draft: SubscriptionModify, admin: AdminDetails, limit: int | None,
    ) -> None:
        plan = plan_patch_limits(self._patch_limit_facts(draft, account))
        await self.enforce_limits(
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
    ) -> list[Group] | None:
        if draft.group_ids is None:
            return None
        return await self.groups(db, draft.group_ids, admin, existing_group_ids={group.id for group in account.groups})

    async def _validate_patch_plan(self, db: AsyncSession, draft: SubscriptionModify, admin: AdminDetails) -> None:
        if draft.next_plan is not None and draft.next_plan.subscription_template_id is not None:
            await self.template_with_access(db, draft.next_plan.subscription_template_id, admin)

    async def _prepare_patch_proxy(
        self, db: AsyncSession, account: Subscription, draft: SubscriptionModify, groups: list[Group] | None,
    ) -> None:
        effective_groups = groups if groups is not None else account.groups
        current = ProxyTable.model_validate(account.proxy_settings)
        current_data = current.dict()
        candidate = ProxyTable.model_validate(draft.proxy_settings.dict() if draft.proxy_settings is not None else current_data)
        # Peer IPs remain pool-managed even if the request supplies replacement values.
        candidate.wireguard.peer_ips = list(current.wireguard.peer_ips or [])
        prepared = await self.prepare_proxy_settings(
            db, effective_groups, candidate, exclude_subscription_uuid=account.uuid,
        )
        if draft.proxy_settings is not None or prepared.dict() != current_data:
            draft.proxy_settings = prepared
