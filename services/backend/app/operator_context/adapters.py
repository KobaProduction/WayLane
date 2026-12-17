"""Translate shared HTTP/CLI operation inputs, scope and lookup errors."""

import re
from datetime import UTC, datetime as dt
from enum import IntEnum
from functools import partial
from typing import Any
from uuid import UUID

from fastapi import HTTPException

from app.db import AsyncSession
from app.db.crud import (
    get_admin,
    get_core_config_by_id,
    get_subscription_template,
)
from app.db.crud.admin import get_admin_by_id
from app.db.crud.group import get_groups_by_ids
from app.db.crud.subscription import get_subscription_by_uuid, get_wireguard_subscription_node_identity
from app.db.models import (
    Admin as DBAdmin,
    CoreConfig,
    Group,
    Subscription,
    SubscriptionTemplate,
)
from app.models.admin import AdminDetails
from app.models.subscription_models import SubscriptionCreate, SubscriptionModify
from app.models.subscription_template import SubscriptionTemplateCreate, SubscriptionTemplateModify
from app.operation.permissions import apply_group_access, get_scope_admin_id
from app.reporting_period.domain import normalize_reporting_dates, reporting_date_issues
from app.subscription.adapters.identity import subscription_from_token
from app.subscription.adapters.legacy import FeedLookup
from app.subscription.adapters.public_access import SqlPublicAccess, SubscriptionRead
from app.subscription.application.group_selection import GroupSelectionHidden, select_subscription_groups
from app.subscription.application.public_access import PublicAccountMissing, require_public_access
from app.subscription.domain.public_access import DenialReason, PublicAccessDenied
from app.subscription.response_policy import Denial

_PUBLIC_DENIAL_DETAILS = {
    DenialReason.technical: "Subscription access denied",
    DenialReason.expiry: "Subscription expired",
    DenialReason.quota: "Subscription traffic limit reached",
    DenialReason.payment: "Subscription payment required",
    DenialReason.commercial: "Subscription access denied",
}


class OperatorType(IntEnum):
    SYSTEM = 0
    API = 1
    WEB = 2
    CLI = 3


class BaseOperation:
    _HTTP_HEADER_NAME_PATTERN = re.compile(r"^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$")

    def __init__(self, operator_type: OperatorType):
        self.operator_type = operator_type

    @classmethod
    def _normalized_response_header(cls, raw_name: Any, raw_value: Any) -> tuple[str, str]:
        header_name, header_value = str(raw_name), str(raw_value)
        if not header_name or header_name != header_name.strip():
            raise ValueError("Invalid response header name: empty or whitespace wrapped")
        if not cls._HTTP_HEADER_NAME_PATTERN.fullmatch(header_name):
            raise ValueError(f'Invalid response header name "{header_name}"')
        if "\r" in header_value or "\n" in header_value or "\x00" in header_value:
            raise ValueError(f'Invalid response header "{header_name}": value contains forbidden control characters')
        try:
            header_name.encode("latin-1")
            header_value.encode("latin-1")
        except UnicodeEncodeError as exc:
            raise ValueError(f'Invalid response header "{header_name}": value contains non latin-1 characters') from exc
        return header_name, header_value

    @classmethod
    def sanitize_response_headers(cls, headers: dict[str, Any] | None) -> dict[str, str]:
        """Validate and normalize headers before building an HTTP response."""
        return dict(
            cls._normalized_response_header(name, value)
            for name, value in (headers or {}).items() if value is not None
        )

    async def raise_error(self, message: str, code: int, db: AsyncSession | None = None):
        """Raise an error based on the operator type."""
        if db:
            await db.rollback()
        if code <= 0:
            code = 408
        if self.operator_type in [OperatorType.API, OperatorType.WEB]:
            raise HTTPException(status_code=code, detail=str(message))
        else:
            raise ValueError(message)

    async def validate_dates(
        self, start: dt | None, end: dt | None, set_default_values: bool,
    ) -> tuple[dt | None, dt | None]:
        """Project period validation onto the current operator's error transport."""
        try:
            start_date, end_date = normalize_reporting_dates(start, end, set_default_values, now=lambda: dt.now(UTC))
            for issue in reporting_date_issues(start_date, end_date):
                await self.raise_error(message=issue, code=400)
            return start_date, end_date
        except ValueError as exc:
            await self.raise_error(message=f"Invalid date range or format: {exc!s}", code=400)

    async def get_validated_sub(
        self,
        db: AsyncSession,
        token: str,
        *,
        load_admin: bool = True,
        load_admin_role: bool = False,
        load_next_plan: bool = True,
        load_usage_logs: bool = True,
        load_groups: bool = True,
        load_lifetime_used_traffic: bool = False,
        wireguard_fast: bool = False,
        feed: FeedLookup | None = None,
    ) -> Subscription:
        port = SqlPublicAccess(
            db, token, verify=feed.resolve if feed else subscription_from_token,
            read=get_subscription_by_uuid, read_wireguard=get_wireguard_subscription_node_identity,
            options=SubscriptionRead(
                load_admin=load_admin, load_admin_role=load_admin_role,
                load_next_plan=load_next_plan, load_usage_logs=load_usage_logs, load_groups=load_groups,
                load_lifetime_used_traffic=load_lifetime_used_traffic,
            ), wireguard_fast=wireguard_fast,
        )
        try:
            return await require_public_access(port)
        except PublicAccountMissing as exc:
            await self.raise_error(message=str(exc), code=404)
        except PublicAccessDenied as exc:
            raise Denial(exc.reason.value, _PUBLIC_DENIAL_DETAILS[exc.reason]) from None

    async def get_validated_subscription_by_uuid(
        self,
        db: AsyncSession,
        subscription_uuid: UUID,
        admin: AdminDetails,
        *,
        load_admin: bool = True,
        load_next_plan: bool = True,
        load_usage_logs: bool = True,
        load_groups: bool = True,
        join_groups: bool = False,
        load_lifetime_used_traffic: bool = False,
        scope_resource: str = "subscriptions",
        scope_action: str = "read",
    ) -> Subscription:
        db_user = await get_subscription_by_uuid(
            db,
            subscription_uuid,
            load_admin=load_admin,
            load_next_plan=load_next_plan,
            load_usage_logs=load_usage_logs,
            load_groups=load_groups,
            join_groups=join_groups,
            load_lifetime_used_traffic=load_lifetime_used_traffic,
            admin_id=get_scope_admin_id(admin, scope_resource, scope_action),
        )
        if not db_user:
            await self.raise_error(message="Subscription not found", code=404)
        return db_user

    async def get_validated_admin(self, db: AsyncSession, username: str) -> DBAdmin:
        db_admin = await get_admin(db, username)
        if not db_admin:
            await self.raise_error(message="Admin not found", code=404)
        return db_admin

    async def get_validated_admin_by_id(self, db: AsyncSession, id: int) -> DBAdmin:
        db_admin = await get_admin_by_id(db, id)
        if not db_admin:
            await self.raise_error(message="Admin not found", code=404)
        return db_admin

    async def validate_all_groups(
        self,
        db,
        model: SubscriptionCreate
        | SubscriptionModify
        | SubscriptionTemplate
        | SubscriptionTemplateCreate
        | SubscriptionTemplateModify,
        admin: AdminDetails | None = None,
        *,
        existing_group_ids: set[int] | list[int] | None = None,
    ) -> list[Group]:
        try:
            return await select_subscription_groups(
                list(model.group_ids or ()),
                allowed=lambda ids: apply_group_access(admin, ids) if admin is not None else None,
                existing=existing_group_ids,
                load=partial(get_groups_by_ids, db, load_users=False, load_inbounds=True),
            )
        except GroupSelectionHidden:
            await self.raise_error("Group not found", 404)

    async def get_validated_subscription_template(self, db: AsyncSession, template_id: int) -> SubscriptionTemplate:
        dbuser_template = await get_subscription_template(db, template_id)
        if not dbuser_template:
            await self.raise_error("Subscription Template not found", 404)
        return dbuser_template

    async def get_validated_core_config(self, db: AsyncSession, core_id) -> CoreConfig:
        """Dependency: Fetch core config or return not found error."""
        db_core_config = await get_core_config_by_id(db, core_id)
        if not db_core_config:
            await self.raise_error(message="Core config not found", code=404)
        return db_core_config
