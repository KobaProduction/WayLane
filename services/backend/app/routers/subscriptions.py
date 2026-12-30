"""Product administration uses only canonical UUIDv4 subscription identity.

Node identifiers remain separate, numeric machine identities. The legacy
Xray/Protobuf account-key field carries the same subscription UUID.
"""

from datetime import UTC, datetime
from typing import Annotated
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import UUID4, AwareDatetime, BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import Select, case, func, select
from sqlalchemy.orm import selectinload, with_expression

from app.core_wireguard_deployment.domain import SiteConflict
from app.db import AsyncSession, get_db
from app.db.crud.admin import directory_username
from app.db.crud.subscription import subscription_hwid_count_subquery
from app.db.crud.wireguard import ensure_wireguard_subnet_pools
from app.db.models import Admin, Subscription, SubscriptionStatus, SubscriptionUpdate
from app.hwid_policy.adapters import resolve_effective_hwid_settings
from app.models.admin import AdminDetails, AdminSimple
from app.models.group import GroupSimple, GroupsSimpleResponse
from app.models.stats import (
    Period,
    SubscriptionCountMetric,
    SubscriptionCountMetricStatsList,
    SubscriptionUsageStatsList,
)
from app.models.subscription_models import (
    DeviceTunnelTraffic,
    SubscriptionCreate as InternalSubscriptionCreate,
    SubscriptionModify,
    SubscriptionsUsageBreakdownQuery,
    SubscriptionsUsageQuery,
    SubscriptionUpdateChart,
    WireGuardDeviceUpdate,
    WireGuardSnapshot,
)
from app.operation.permissions import (
    PermissionDenied,
    apply_group_access,
    enforce_permission,
    enforce_scope,
    is_scope_all,
)
from app.operator_context.adapters import BaseOperation, OperatorType
from app.settings import hwid_settings, subscription_settings
from app.subscription.adapters.admin_devices import AdminDeviceOperation
from app.subscription.adapters.catalog import read_catalog
from app.subscription.adapters.entitlement import SqlEntitlement
from app.subscription.adapters.legacy import alias_active, read_alias
from app.subscription.adapters.link_edits import SqlLinkEdits
from app.subscription.adapters.management import SubscriptionManagementOperation
from app.subscription.adapters.policy import SqlPolicy
from app.subscription.adapters.public_batch import SqlPublicBatch
from app.subscription.adapters.scoped_usage_reset import SqlGlobalUsageReset, SqlScopedUsageReset
from app.subscription.adapters.standalone_editor import (
    active_group_additions,
    browse_group_options,
    can_browse_group_options,
    can_edit_standalone,
    can_filter_groups,
    editable_current_groups,
    save_standalone_note,
    standalone_version,
)
from app.subscription.adapters.wireguard_devices import update_peer
from app.subscription.application.entitlement import update_entitlement as apply_entitlement
from app.subscription.application.group_selection import GroupSelectionHidden
from app.subscription.application.link_edits import LinkCollision, update_links
from app.subscription.application.policy import update_policy
from app.subscription.application.public_batch import SelectionNotFound, SubscriptionBatchAction, run_batch
from app.subscription.application.usage_reset import (
    GlobalTrafficScopeRequired,
    TrafficScopeHidden,
    reset_global_usage,
    reset_scoped_usage,
)
from app.subscription.domain.catalog import CatalogFilter, CatalogOrder
from app.subscription.domain.entitlement import (
    EntitlementConflict,
    EntitlementRevision,
    SubscriptionEntitlement,
    is_core_managed,
)
from app.subscription.domain.link_edits import InvalidRetainedLink, LinkEdit, LinkRotated, LinkVersion
from app.subscription.domain.policy import PolicyRejected, PolicyRejection, PolicyUpdate
from app.subscription.public_url import issue_public_subscription_url

from .authentication import get_current, require_permission
from .dependencies.subscription_owner import can_browse_owners, catalog_owner
from .dependencies.subscription_queries import get_subscriptions_usage_breakdown_query, get_subscriptions_usage_query
from .subscription_traffic_http import router as traffic_router

router = APIRouter(prefix="/api/subscriptions", tags=["Subscriptions"])
router.include_router(traffic_router)


class SubscriptionSummary(BaseModel):
    note: str | None = Field(default=None, exclude_if=lambda value: value is None)
    uuid: UUID
    allowed_actions: list[str] | None = Field(default=None, exclude_if=lambda value: value is None)
    owner: AdminSimple | None = Field(default=None, exclude_if=lambda value: value is None)
    managed: bool
    payment_required: bool
    entitlement: SubscriptionEntitlement
    entitlement_revision: int
    policy_revision: int
    technical_status: str
    group_ids: list[int]
    expire_at: datetime | None
    traffic_limit: int | None
    device_limit: int | None
    effective_device_limit: int | None
    inherited_device_limit: int | None
    inherited_device_tracking: bool
    device_count: int | None
    device_tracking: bool
    used_traffic: int
    automatic_reset: bool
    last_traffic_at: datetime | None
    last_refresh_at: datetime | None = Field(default=None, exclude_if=lambda value: value is None)
    edit_version: str | None = None
    edit_group_options: list[GroupSimple] | None = None


class SubscriptionPage(BaseModel):
    items: list[SubscriptionSummary]
    total: int
    limit: int
    offset: int
    owner_scope_name: str | None = Field(default=None, exclude_if=lambda value: value is None)
    owner_scope_id: int | None = Field(default=None, exclude_if=lambda value: value is None)


class SubscriptionEntitlementChange(BaseModel):
    entitlement: SubscriptionEntitlement
    revision: int = Field(ge=1)


class CreateSubscriptionRequest(BaseModel):
    note: str | None = Field(default=None, max_length=500)
    uuid: UUID4 = Field(default_factory=uuid4)
    group_ids: list[Annotated[int, Field(gt=0, le=2**63 - 1)]] = Field(default_factory=list, max_length=1000)
    expire_at: datetime | None = None
    traffic_limit: int | None = Field(default=None, ge=0)
    device_limit: int | None = Field(default=None, ge=0)
    # Commercial entitlement is always initially unpaid. Only the Core
    # service identity can activate it after successful business authorization.
    model_config = ConfigDict(extra="forbid")


class StandaloneSubscriptionChange(BaseModel):
    note: str | None = Field(default=None, max_length=500)
    model_config = ConfigDict(extra="forbid")
    expected_version: str = Field(pattern=r"^[a-f0-9]{64}$")
    group_ids: list[Annotated[int, Field(gt=0, le=2**63 - 1, strict=True)]] | None = Field(default=None, max_length=1000)
    expire_at: AwareDatetime | None = None
    traffic_limit: int | None = Field(default=None, ge=0, le=2**63 - 1, strict=True)
    device_limit: int | None = Field(default=None, ge=0, le=2**31 - 1, strict=True)

    @model_validator(mode="after")
    def require_changes(self):
        if self.model_fields_set == {"expected_version"}:
            raise ValueError("Provide at least one editable field")
        if "group_ids" in self.model_fields_set and self.group_ids is None:
            raise ValueError("group_ids must be an array")
        return self

    def draft(self) -> SubscriptionModify:
        changes = self.model_dump(exclude_unset=True, exclude={"expected_version", "expire_at", "traffic_limit", "device_limit"})
        if "note" in self.model_fields_set:
            changes["note"] = (self.note or "").strip()
        if "expire_at" in self.model_fields_set:
            changes["expire"] = self.expire_at or 0
        if "traffic_limit" in self.model_fields_set:
            changes["data_limit"] = self.traffic_limit or 0
        if "device_limit" in self.model_fields_set:
            changes["hwid_limit"] = self.device_limit
        return SubscriptionModify(**changes)


class SubscriptionPolicyChange(BaseModel):
    revision: int = Field(ge=0)
    group_ids: list[int] | None = None
    expire_at: datetime | None = None
    traffic_limit: int | None = Field(default=None, ge=0)
    device_limit: int | None = Field(default=None, ge=0)
    enabled: bool | None = None


class SubscriptionDevice(BaseModel):
    tunnel_traffic: DeviceTunnelTraffic | None = None
    wireguard_snapshot: WireGuardSnapshot | None = None
    wireguard_addresses: list[str] = Field(default_factory=list)
    wireguard_public_key: str | None = None
    hwid: str
    device_os: str | None
    os_version: str | None
    device_model: str | None
    created_at: datetime
    last_used_at: datetime


class SubscriptionDeviceList(BaseModel):
    devices: list[SubscriptionDevice]
    count: int


class SubscriptionLink(BaseModel):
    subscription_uuid: UUID
    url: str


def _admin_device_operation() -> AdminDeviceOperation:
    return AdminDeviceOperation(BaseOperation(OperatorType.API).get_validated_subscription_by_uuid)


def _detail_actions(admin: AdminDetails, subscription: Subscription) -> list[str]:
    actions = []
    for resource, action in (
        ("subscriptions", "update"), ("subscriptions", "revoke_sub"), ("subscriptions", "reset_usage"),
        ("hwids", "read"), ("hwids", "delete"),
    ):
        try:
            enforce_permission(admin, resource, action)
            enforce_scope(admin, resource, action, subscription.admin_id)
        except PermissionDenied:
            continue
        actions.append(f"{resource}.{action}")
    return actions


async def _summary(
    subscription: Subscription, admin: AdminDetails | None = None, *, owner: AdminSimple | None = None,
) -> SubscriptionSummary:
    return SubscriptionSummary(
        uuid=subscription.uuid,
        owner=owner,
        note=subscription.note,
        allowed_actions=_detail_actions(admin, subscription) if admin else None,
        managed=is_core_managed(subscription),
        entitlement=subscription.entitlement,
        entitlement_revision=subscription.entitlement_revision,
        policy_revision=subscription.policy_revision,
        technical_status=subscription.status.value,
        group_ids=subscription.group_ids,
        expire_at=subscription.expire,
        traffic_limit=subscription.data_limit,
        **await _summary_device_policy(subscription),
        used_traffic=subscription.used_traffic,
        automatic_reset=subscription.data_limit_reset_strategy.value != "no_reset",
        last_traffic_at=subscription.online_at,
        payment_required=await subscription.awaitable_attrs.payment_required,
        **_standalone_edit_details(subscription, admin),
    )


def _standalone_edit_details(subscription: Subscription, admin: AdminDetails | None) -> dict:
    if admin is None or not can_edit_standalone(admin, subscription):
        return {}
    return {"edit_version": standalone_version(subscription), "edit_group_options": editable_current_groups(admin, subscription)}


async def _summary_device_policy(subscription: Subscription) -> dict:
    role = subscription.admin.role if subscription.admin else None
    policy = resolve_effective_hwid_settings(await hwid_settings(), role.hwid if role else None)
    explicit = subscription.hwid_limit
    inherited_tracking = bool(policy and policy.enabled)
    inherited_limit = policy.fallback_limit if policy else None
    tracking = inherited_tracking and explicit != 0
    limit = explicit if explicit is not None else inherited_limit
    return {
        "last_refresh_at": subscription.last_refresh_at,
        "device_limit": explicit,
        "effective_device_limit": limit if tracking else 0,
        "inherited_device_limit": inherited_limit if inherited_tracking else None,
        "inherited_device_tracking": inherited_tracking,
        "device_tracking": tracking,
        "device_count": subscription.hwid_count if tracking else None,
    }


def _scoped_statement(admin: AdminDetails, *, resource: str = "subscriptions", action: str = "read"):
    statement = select(Subscription).options(selectinload(Subscription.groups), selectinload(Subscription.admin).selectinload(Admin.role))
    if not is_scope_all(admin, resource, action):
        statement = statement.where(Subscription.admin_id == admin.id)
    return statement


def _catalog_statement(admin: AdminDetails):
    latest = select(func.max(SubscriptionUpdate.created_at)).where(
        SubscriptionUpdate.subscription_uuid == Subscription.uuid,
    ).correlate(Subscription).scalar_subquery()
    statement = _scoped_statement(admin).options(with_expression(Subscription.last_refresh_at, latest))
    try:
        enforce_permission(admin, "hwids", "read")
    except PermissionDenied:
        return statement
    count = subscription_hwid_count_subquery()
    if not is_scope_all(admin, "hwids", "read"):
        count = case((Subscription.admin_id == admin.id, count), else_=None)
    return statement.options(with_expression(Subscription.hwid_count, count))


async def _find_subscription(
    db: AsyncSession,
    subscription_uuid: UUID,
    admin: AdminDetails,
    *,
    resource: str = "subscriptions",
    action: str = "read",
    lock: bool = False,
    require_read_scope: bool = False,
):
    statement = _scoped_statement(admin, resource=resource, action=action).where(Subscription.uuid == subscription_uuid)
    if resource == "hwids" or require_read_scope:
        # Independent update/device grants never widen subscription visibility.
        try:
            enforce_permission(admin, "subscriptions", "read")
        except PermissionDenied as exc:
            raise HTTPException(status_code=403, detail="Subscription read permission required") from exc
        if not is_scope_all(admin, "subscriptions", "read"):
            statement = statement.where(Subscription.admin_id == admin.id)
    if lock:
        statement = statement.with_for_update(of=Subscription).execution_options(populate_existing=True)
    return await _load_subscription(db, statement)


async def _load_subscription(db: AsyncSession, statement: Select) -> Subscription:
    subscription = (await db.execute(statement)).scalar_one_or_none()
    if subscription is None:
        raise HTTPException(status_code=404, detail="Subscription not found")
    return subscription


async def _require_active_groups(
    db: AsyncSession, admin: AdminDetails, requested: list[int], *, retained: list[int] | None = None,
) -> None:
    try:
        await active_group_additions(db, admin, requested, retained=retained)
    except GroupSelectionHidden:
        raise HTTPException(404, "Group not found or unavailable") from None


@router.get("/group-options", response_model=GroupsSimpleResponse)
async def subscription_group_options(
    search: str = Query(default="", max_length=128),
    for_catalog: bool = False,
    limit: int = Query(default=30, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(get_current),
):
    permitted = can_filter_groups(admin) if for_catalog else can_browse_group_options(admin)
    if not permitted:
        raise HTTPException(403, "Permission to browse subscription groups is required")
    return await browse_group_options(db, admin, search=search, limit=limit, offset=offset, include_disabled=for_catalog)


@router.post("", response_model=SubscriptionSummary, status_code=status.HTTP_201_CREATED)
async def create_subscription(
    body: CreateSubscriptionRequest,
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("subscriptions", "create")),
):
    await _require_active_groups(db, admin, body.group_ids)
    # The same UUID identifies the subscription in storage, API and node account payloads.
    operation = SubscriptionManagementOperation(operator_type=OperatorType.API)
    await operation.create_subscription(
        db,
        new_user=InternalSubscriptionCreate(
            uuid=body.uuid,
            note=(body.note or "").strip() or None,
            status=SubscriptionStatus.active,
            group_ids=body.group_ids,
            expire=body.expire_at,
            data_limit=body.traffic_limit,
            hwid_limit=body.device_limit,
        ),
        admin=admin,
    )
    subscription = await _find_subscription(db, body.uuid, admin)
    # Creation stages a durable refresh with its commit. The model
    # defaults to payment_required; no request field can bypass admission.
    return await _summary(subscription)


async def require_core_entitlement_key(admin: AdminDetails = Depends(get_current)) -> AdminDetails:
    """Accept only explicitly scoped custom API keys for Core's billing decisions.

    Neither human admin sessions (including the owner) nor inheriting keys
    can decide commercial entitlement. This uses the existing WayLane API key,
    with an additional grant, rather than another shared secret or token.
    """
    if admin.custom_api_key_id is None:
        raise HTTPException(status_code=403, detail="A scoped Core service API key is required")
    try:
        enforce_permission(admin, "subscriptions", "set_entitlement")
    except PermissionDenied as exc:
        raise HTTPException(status_code=403, detail="Core entitlement grant is required") from exc
    return admin


async def require_core_policy_key(
    admin: AdminDetails = Depends(require_core_entitlement_key),
) -> AdminDetails:
    """Commercial subscription policy has the same service authority as entitlement."""
    try:
        enforce_permission(admin, "subscriptions", "update")
    except PermissionDenied as exc:
        raise HTTPException(status_code=403, detail="Core subscription policy grant is required") from exc
    return admin


_POLICY_ERRORS = {
    PolicyRejection.hidden: (404, "Subscription not found"),
    PolicyRejection.stale: (409, "Stale subscription policy revision"),
    PolicyRejection.null_groups: (422, "group_ids must be an array"),
    PolicyRejection.conflict: (409, "Conflicting subscription policy revision"),
}


@router.put("/{subscription_uuid}/policy", response_model=SubscriptionSummary)
async def update_subscription_policy(
    subscription_uuid: UUID,
    body: SubscriptionPolicyChange,
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_core_policy_key),
):
    request = PolicyUpdate(
        body.revision, frozenset(body.model_fields_set),
        tuple(body.group_ids) if body.group_ids is not None else None,
        body.expire_at, body.traffic_limit, body.device_limit, body.enabled,
    )
    port = SqlPolicy(db, admin, subscription_uuid, find=_find_subscription, project=_summary)
    try:
        return await update_policy(port, request)
    except PolicyRejected as exc:
        code, message = _POLICY_ERRORS[exc.reason]
        raise HTTPException(code, message) from None


def _catalog_groups(admin: AdminDetails, groups: list[int] | None) -> tuple[int, ...] | None:
    if not groups:
        return None
    if not can_filter_groups(admin):
        raise HTTPException(403, "Permission to filter subscription groups is required")
    allowed = apply_group_access(admin, groups)
    return tuple(groups if allowed is None else allowed)


def _catalog_identity(actor: AdminDetails, account: Admin | None) -> AdminSimple | None:
    if account is None or not can_browse_owners(actor):
        return None
    if not actor.is_owner and (account.role is None or account.role.is_owner):
        return None
    return AdminSimple.model_validate(account)


@router.get("", response_model=SubscriptionPage)
async def list_subscriptions(
    limit: int = Query(default=30, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    uuid_search: str = Query(default="", max_length=36, pattern=r"^([0-9A-Fa-f][0-9A-Fa-f-]*)?$"),
    technical_status: SubscriptionStatus | None = None,
    sort: CatalogOrder = CatalogOrder.newest,
    group_ids: Annotated[list[Annotated[int, Field(gt=0)]] | None, Query(max_length=100)] = None,
    owner_id: Annotated[int | None, Query(ge=1, le=2_147_483_647)] = None,
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("subscriptions", "read")),
):
    filters = CatalogFilter(
        uuid_search, _catalog_groups(admin, group_ids), technical_status.value if technical_status else None, sort,
        owner_id=catalog_owner(admin, owner_id),
    )
    name = None
    if owner_id is not None:
        name = await directory_username(db, owner_id, include_owner=admin.is_owner)
        if name is None:
            return SubscriptionPage(items=[], total=0, limit=limit, offset=offset, owner_scope_id=owner_id)
    rows, total = await read_catalog(db, _catalog_statement(admin), filters, limit=limit, offset=offset)
    return SubscriptionPage(
        items=[await _summary(row, owner=_catalog_identity(admin, row.admin) if owner_id is None else None) for row in rows],
        total=total, limit=limit, offset=offset,
        owner_scope_name=name,
        owner_scope_id=filters.owner_id,
    )


async def require_core_usage_key(
    admin: AdminDetails = Depends(require_core_policy_key),
) -> AdminDetails:
    try:
        enforce_permission(admin, "subscriptions", "reset_usage")
    except PermissionDenied as exc:
        raise HTTPException(status_code=403, detail="Core usage grant is required") from exc
    return admin


@router.post("/traffic/reset-all", status_code=status.HTTP_204_NO_CONTENT)
async def reset_all_subscription_usage(
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_core_usage_key),
):
    """Core-authorized global technical reset; re-evaluate UUID admission.

    Resetting commercial counters must not restart unrelated VPN Cores.
    Current Xray subscription entitlement is rebuilt over the authenticated
    WSS desired-state channel. User counter telemetry is never reset here.
    """
    try:
        await reset_global_usage(SqlGlobalUsageReset(db, admin))
    except GlobalTrafficScopeRequired:
        raise HTTPException(status_code=403, detail="Core global reset requires all scope") from None


class SubscriptionBatchRequest(BaseModel):
    uuids: set[UUID4] = Field(min_length=1, max_length=100)
    model_config = ConfigDict(extra="forbid")


class SubscriptionBatchResult(BaseModel):
    uuids: list[UUID]
    count: int


@router.post("/bulk/{action}", response_model=SubscriptionBatchResult)
async def perform_subscription_batch_action(
    action: SubscriptionBatchAction,
    body: SubscriptionBatchRequest,
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(get_current),
):
    """Translate public UUID identities into private node IDs under action RBAC."""
    port = SqlPublicBatch(db, admin, scoped=_scoped_statement, require_core=require_core_entitlement_key)
    try:
        affected = await run_batch(port, action, body.uuids)
    except SelectionNotFound:
        raise HTTPException(status_code=404, detail="Subscription selection not found") from None
    return SubscriptionBatchResult(uuids=affected, count=len(affected))



@router.get("/analytics/usage", response_model=SubscriptionUsageStatsList)
async def get_subscription_usage_metrics(
    query: Annotated[SubscriptionsUsageBreakdownQuery, Depends(get_subscriptions_usage_breakdown_query)],
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("subscriptions", "read")),
):
    return await SubscriptionManagementOperation(operator_type=OperatorType.API).get_subscriptions_usage(
        db, admin=admin, query=query
    )


@router.get("/analytics/counts/{metric}", response_model=SubscriptionCountMetricStatsList)
async def get_subscription_count_metrics(
    metric: SubscriptionCountMetric,
    query: Annotated[SubscriptionsUsageQuery, Depends(get_subscriptions_usage_query)],
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("subscriptions", "read")),
):
    return await SubscriptionManagementOperation(operator_type=OperatorType.API).get_subscriptions_count_metric(
        db, admin=admin, metric=metric, query=query
    )


@router.get("/analytics/client-updates", response_model=SubscriptionUpdateChart)
async def get_subscription_client_update_metrics(
    subscription_uuid: UUID | None = None,
    admin_id: int | None = None,
    period: Period = Period.hour,
    start: datetime | None = None,
    end: datetime | None = None,
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("subscriptions", "read")),
):
    subscription = await _find_subscription(db, subscription_uuid, admin) if subscription_uuid is not None else None
    return await SubscriptionManagementOperation(operator_type=OperatorType.API).get_subscriptions_sub_update_chart(
        db,
        admin=admin,
        subscription_uuid=subscription.uuid if subscription is not None else None,
        admin_id=admin_id,
        period=period,
        start=start,
        end=end,
    )


@router.get("/{subscription_uuid}", response_model=SubscriptionSummary)
async def get_subscription(
    subscription_uuid: UUID,
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("subscriptions", "read")),
):
    statement = _catalog_statement(admin).where(Subscription.uuid == subscription_uuid)
    return await _summary(await _load_subscription(db, statement), admin)


@router.patch("/{subscription_uuid}", response_model=SubscriptionSummary)
async def edit_standalone_subscription(
    subscription_uuid: UUID4,
    body: StandaloneSubscriptionChange,
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("subscriptions", "update")),
):
    if body.group_ids is not None:
        await ensure_wireguard_subnet_pools(db, subscription_uuid)
    row = await _find_subscription(db, subscription_uuid, admin, action="update", lock=True, require_read_scope=True)
    if not can_edit_standalone(admin, row):
        raise HTTPException(403, "This subscription is not editable by the panel operator")
    if body.expected_version != standalone_version(row):
        raise HTTPException(409, "Subscription changed; reload before saving")
    if body.model_fields_set == {"expected_version", "note"}:
        await save_standalone_note(db, row, body.note)
        return await _summary(row, admin)
    if body.group_ids is not None:
        await _require_active_groups(db, admin, body.group_ids, retained=row.group_ids)
    operation = SubscriptionManagementOperation(operator_type=OperatorType.API)
    await operation.modify_subscription_by_uuid(db, subscription_uuid, body.draft(), admin)
    return await _summary(await _find_subscription(db, subscription_uuid, admin), admin)


@router.put("/{subscription_uuid}/entitlement", response_model=SubscriptionSummary)
async def update_entitlement(
    subscription_uuid: UUID,
    body: SubscriptionEntitlementChange,
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_core_entitlement_key),
):
    port = SqlEntitlement(db, admin, subscription_uuid, find=_find_subscription, project=_summary)
    try:
        return await apply_entitlement(port, EntitlementRevision(body.revision, body.entitlement.value))
    except EntitlementConflict:
        raise HTTPException(status_code=409, detail="Stale or conflicting subscription revision") from None


@router.get("/{subscription_uuid}/devices", response_model=SubscriptionDeviceList)
async def get_subscription_devices(
    subscription_uuid: UUID,
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("hwids", "read")),
):
    subscription = await _find_subscription(db, subscription_uuid, admin, resource="hwids", action="read")
    result = await _admin_device_operation().get_subscription_hwids(
        db, subscription_uuid=subscription.uuid, admin=admin
    )
    for device in result.hwids:
        if device.wireguard_snapshot:
            device.wireguard_snapshot.can_edit = admin.is_owner and can_edit_standalone(admin, subscription)
    return SubscriptionDeviceList(
        devices=[SubscriptionDevice.model_validate(device.model_dump(exclude={"id"})) for device in result.hwids],
        count=result.count,
    )


@router.put("/{subscription_uuid}/devices/{hwid}/wireguard", status_code=204)
async def update_wireguard_device(
    subscription_uuid: UUID,
    hwid: str,
    body: WireGuardDeviceUpdate,
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("subscriptions", "update")),
):
    if not admin.is_owner:
        raise HTTPException(status_code=403, detail="Only the owner can change WireGuard routes")
    subscription = await _find_subscription(db, subscription_uuid, admin, resource="hwids", action="read")
    if not can_edit_standalone(admin, subscription):
        raise HTTPException(403, "This subscription is not editable by the panel operator")
    try:
        if not await update_peer(db, subscription_uuid, hwid, body.model_dump()):
            raise HTTPException(status_code=404, detail="Unknown WireGuard device")
        await db.commit()
    except SiteConflict as error:
        raise HTTPException(status_code=409, detail=str(error)) from None


@router.delete("/{subscription_uuid}/devices/{hwid}")
async def delete_subscription_device(
    subscription_uuid: UUID,
    hwid: str,
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("hwids", "delete")),
):
    subscription = await _find_subscription(db, subscription_uuid, admin, resource="hwids", action="delete")
    return await _admin_device_operation().delete_subscription_hwid(
        db, subscription_uuid=subscription.uuid, hwid=hwid, admin=admin
    )


@router.post("/{subscription_uuid}/devices/reset")
async def reset_subscription_devices(
    subscription_uuid: UUID,
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("hwids", "delete")),
):
    subscription = await _find_subscription(db, subscription_uuid, admin, resource="hwids", action="delete")
    return await _admin_device_operation().reset_subscription_hwids(
        db, subscription_uuid=subscription.uuid, admin=admin
    )


async def _apply_traffic_reset(
    db: AsyncSession, subscription_uuid: UUID, admin: AdminDetails, operation_uuid: UUID | None
) -> SubscriptionSummary:
    port = SqlScopedUsageReset(db, admin, subscription_uuid, find=_find_subscription, project=_summary)
    try:
        return await reset_scoped_usage(port, operation_uuid)
    except TrafficScopeHidden:
        raise HTTPException(status_code=404, detail="Subscription not found") from None


@router.post("/{subscription_uuid}/traffic/reset", response_model=SubscriptionSummary)
async def reset_subscription_traffic(
    subscription_uuid: UUID,
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_core_usage_key),
):
    return await _apply_traffic_reset(db, subscription_uuid, admin, None)


@router.put("/{subscription_uuid}/traffic/resets/{operation_uuid}", response_model=SubscriptionSummary)
async def apply_subscription_traffic_reset(
    subscription_uuid: UUID,
    operation_uuid: UUID4,
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_core_usage_key),
):
    """Apply a durable technical reset once, returning current subscription state on replay."""
    return await _apply_traffic_reset(db, subscription_uuid, admin, operation_uuid)


@router.delete("/{subscription_uuid}", status_code=status.HTTP_204_NO_CONTENT)
async def remove_subscription(
    subscription_uuid: UUID,
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("subscriptions", "delete")),
):
    subscription = await _find_subscription(db, subscription_uuid, admin, action="delete")
    operation = SubscriptionManagementOperation(operator_type=OperatorType.API)
    await operation.remove_subscription_by_uuid(db, subscription_uuid=subscription.uuid, admin=admin)


@router.post("/{subscription_uuid}/reissue", response_model=SubscriptionLink)
async def reissue_subscription(
    subscription_uuid: UUID,
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("subscriptions", "revoke_sub")),
):
    # Reissue both VPN credentials and the access URL in one provider operation.
    await _find_subscription(db, subscription_uuid, admin, action="revoke_sub")
    operation = SubscriptionManagementOperation(operator_type=OperatorType.API)
    reissued = await operation.revoke_subscription_sub_by_uuid(db, subscription_uuid=subscription_uuid, admin=admin)
    return SubscriptionLink(subscription_uuid=reissued.uuid, url=reissued.subscription_url)


class LinkSettings(SubscriptionLink):
    link_revision: int
    legacy_active: bool
    public_uuid: UUID4
    legacy_url: str | None
    legacy_expires_at: datetime | None
    legacy_last_used_at: datetime | None
    generation: int


class LinkUpdate(BaseModel):
    link_revision: int = Field(ge=1)
    model_config = ConfigDict(extra="forbid")
    public_uuid: UUID4
    generation: int = Field(ge=1)
    legacy_url: str | None = Field(max_length=4096)
    legacy_expires_at: AwareDatetime | None = None
    keep_previous: bool = False


def _utc(value: datetime | None) -> datetime | None:
    return value.replace(tzinfo=UTC) if value and not value.tzinfo else value


async def _link_settings(row: Subscription) -> LinkSettings:
    alias = read_alias(row)
    return LinkSettings(
        link_revision=row.link_revision, legacy_active=await alias_active(row, alias),
        **(await _subscription_link(row)).model_dump(), public_uuid=row.public_uuid,
        legacy_url=alias.url if alias else None, legacy_expires_at=_utc(row.legacy_expires_at),
        legacy_last_used_at=_utc(row.legacy_last_used_at), generation=row.access_generation,
    )


@router.get("/{subscription_uuid}/links", response_model=LinkSettings)
async def read_subscription_links(
    subscription_uuid: UUID, db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("subscriptions", "read")),
):
    return await _link_settings(await _find_subscription(db, subscription_uuid, admin))


@router.put("/{subscription_uuid}/links", response_model=LinkSettings)
async def update_subscription_links(
    subscription_uuid: UUID, body: LinkUpdate, db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("subscriptions", "update")),
):
    port = SqlLinkEdits(
        db, admin, subscription_uuid, find=_find_subscription, project=_link_settings, issue=_subscription_link,
        legacy_url=body.legacy_url, legacy_expires_at=body.legacy_expires_at,
    )
    version = LinkVersion(body.generation, body.public_uuid, body.link_revision)
    draft = LinkEdit(version, body.keep_previous, bool(body.legacy_url))
    try:
        return await update_links(port, draft)
    except LinkRotated:
        raise HTTPException(409, "Link settings changed") from None
    except InvalidRetainedLink:
        raise HTTPException(422, "The current URL is selected by the server") from None
    except LinkCollision:
        raise HTTPException(409, "Public UUID or legacy URL already in use") from None


@router.get("/{subscription_uuid}/link", response_model=SubscriptionLink)
async def get_subscription_link(
    subscription_uuid: UUID,
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("subscriptions", "read")),
):
    subscription = await _find_subscription(db, subscription_uuid, admin)
    return await _subscription_link(subscription)


async def _subscription_link(subscription: Subscription) -> SubscriptionLink:
    settings = await subscription_settings()
    return SubscriptionLink(
        subscription_uuid=subscription.uuid,
        url=await issue_public_subscription_url(subscription, url_prefix=settings.url_prefix),
    )
