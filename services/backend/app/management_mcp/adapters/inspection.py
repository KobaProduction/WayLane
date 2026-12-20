"""Database-only projection for scoped MCP inspection. No runtime is contacted."""

from collections.abc import Callable, Mapping
from datetime import UTC, datetime, timedelta
from typing import cast
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import load_only

from app.blazecore_control.domain.release import BLAZE_CAPABILITY
from app.blazecore_native_gate.adapters.document import BLAZE_DOCUMENT_CAPABILITY
from app.blazecore_profile.domain import BLAZE_SWAP_CAPABILITY
from app.core_configs_catalog.adapters import repository
from app.core_configs_catalog.adapters.document import is_document_source, modern_entries
from app.core_editor_history.adapters import SQLVersionHistory
from app.core_editor_history.application import version_list
from app.core_editor_history.domain import HistoryDocument
from app.db.models import (
    CoreConfig,
    CoreType,
    Subscription,
    blazecore_saved_configs,
    node_agent_blazecore_profiles,
    node_agent_registrations,
    node_agent_xray_desired,
)
from app.management_mcp.domain.inspection import (
    AdmissionOutcome,
    CoreAssignmentView,
    CoreRevision,
    CoreTarget,
    CoreValidation,
    CoreView,
    NodeReadiness,
    NodeStatus,
    NodeView,
    SubscriptionAdmission,
    SubscriptionStatus,
    SubscriptionView,
)
from app.subscription.domain.entitlement import entitlement_allows_access
from app.subscription.domain.public_access import commercial_denial, technical_denial
from app.tls_material.domain import TlsPresetError
from app.xray_resources.domain import validate_editor_core

_REG = node_agent_registrations.c
_BLAZE_PROFILE = node_agent_blazecore_profiles.c
_XRAY_DESIRED = node_agent_xray_desired.c
_BLAZE = blazecore_saved_configs.c


def _utc(value: datetime) -> datetime:
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


def _node_status(raw: str) -> NodeStatus:
    return cast(NodeStatus, raw) if raw in ("approved", "pending", "revoked") else "unknown"


def _node_view(node_uuid: UUID, row: Mapping) -> NodeView:
    caps = row["capabilities"]
    flags = {cap for cap in caps if isinstance(cap, str)} if isinstance(caps, list) else set()
    seen = _utc(row["last_seen_at"]) if row["last_seen_at"] is not None else None
    return NodeView(
        node_uuid, _node_status(row["status"]), seen, "xray.protobuf.binary" in flags,
        BLAZE_CAPABILITY in flags, {BLAZE_CAPABILITY, BLAZE_DOCUMENT_CAPABILITY, BLAZE_SWAP_CAPABILITY} <= flags,
    )


def _admission_outcome(row: Subscription) -> AdmissionOutcome:
    technical = technical_denial(row)
    if technical:
        return cast(AdmissionOutcome, technical.value)
    if entitlement_allows_access(
        row.entitlement, payment_required=row.payment_required, entitlement_revision=row.entitlement_revision, policy_revision=row.policy_revision,
    ):
        return "local_gates_allow"
    return cast(AdmissionOutcome, commercial_denial(row.entitlement).value)


class SqlInspection:
    def __init__(self, db: AsyncSession, clock: Callable[[], datetime] | None = None) -> None:
        self.db = db
        self.clock = clock or (lambda: datetime.now(UTC))

    async def core(self, target: CoreTarget) -> CoreView | None:
        if target.engine == "xray":
            query = select(CoreConfig.revision).where(CoreConfig.id == target.identifier, CoreConfig.type == CoreType.xray)
        else:
            query = select(_BLAZE.revision).where(_BLAZE.id == str(target.identifier))
        revision = await self.db.scalar(query)
        if revision is None:
            return None
        versions = await version_list(SQLVersionHistory(self.db), HistoryDocument(target.engine, str(target.identifier)))
        revisions = tuple(CoreRevision(item["revision"], _utc(item["created_at"])) for item in versions)
        return CoreView(target.key, revision, revisions)

    async def validate(self, target: CoreTarget, revision: int) -> CoreValidation | None:
        if target.engine == "xray":
            return await self._validate_xray(target, revision)
        return await self._validate_blaze(target, revision)

    async def _validate_xray(self, target: CoreTarget, revision: int) -> CoreValidation | None:
        stmt = select(CoreConfig.revision, CoreConfig.config).where(
            CoreConfig.id == target.identifier, CoreConfig.type == CoreType.xray,
        )
        row = (await self.db.execute(stmt)).one_or_none()
        if row is None:
            return None
        if row.revision != revision:
            return CoreValidation(target.key, row.revision, "stale")
        try:
            validate_editor_core(row.config)
        except (ValueError, TypeError, RecursionError):
            return CoreValidation(target.key, row.revision, "invalid")
        return CoreValidation(target.key, row.revision, "valid")

    async def _validate_blaze(self, target: CoreTarget, revision: int) -> CoreValidation | None:
        row = await repository.saved_row(self.db, str(target.identifier))
        if row is None:
            return None
        current = row["revision"]
        if current != revision:
            return CoreValidation(target.key, current, "stale")
        source = row["encrypted_native_config"]
        try:
            if not is_document_source(source):
                return CoreValidation(target.key, current, "unsupported")
            await repository.validate_native_document(self.db, row, modern_entries(source), document_v1=True)
        except (ValueError, TypeError, KeyError, TlsPresetError, RecursionError):
            return CoreValidation(target.key, current, "invalid")
        return CoreValidation(target.key, current, "valid")

    async def assignment(self, target: CoreTarget, node_uuid: UUID) -> CoreAssignmentView:
        if target.engine == "xray":
            record = _XRAY_DESIRED
            match = record.source_core_id == target.identifier
            applied = (record.generation == record.applied_generation) & (record.runtime_status == "running")
        else:
            record = _BLAZE_PROFILE
            match = record.source_config_id == str(target.identifier)
            applied = (record.revision == record.applied_revision) & (record.status == "applied")
        row = (await self.db.execute(select(applied).where(match, record.node_uuid == str(node_uuid)))).one_or_none()
        return CoreAssignmentView(target.key, node_uuid, row is not None, bool(row[0]) if row is not None else False)

    async def node(self, node_uuid: UUID) -> NodeView | None:
        stmt = select(_REG.status, _REG.last_seen_at, _REG.capabilities).where(_REG.node_uuid == str(node_uuid))
        row = (await self.db.execute(stmt)).mappings().one_or_none()
        return _node_view(node_uuid, row) if row is not None else None

    async def readiness(self, node_uuid: UUID) -> NodeReadiness | None:
        node = await self.node(node_uuid)
        if node is None:
            return None
        now = self.clock()
        seen = node.last_seen_at
        fresh = node.status == "approved" and seen is not None and now - timedelta(seconds=90) <= seen <= now
        return NodeReadiness(node, fresh)

    async def subscription(self, subscription_uuid: UUID) -> SubscriptionView | None:
        state = await self.db.scalar(select(Subscription.status).where(Subscription.uuid == subscription_uuid))
        return SubscriptionView(subscription_uuid, cast(SubscriptionStatus, state.value)) if state is not None else None

    async def admission(self, subscription_uuid: UUID) -> SubscriptionAdmission | None:
        stmt = select(Subscription).options(load_only(
            Subscription.uuid, Subscription.payment_required, Subscription.entitlement, Subscription.entitlement_revision, Subscription.policy_revision,
            Subscription.status, Subscription._expire, Subscription.data_limit, Subscription.used_traffic, raiseload=True,
        )).where(Subscription.uuid == subscription_uuid)
        row = await self.db.scalar(stmt)
        return SubscriptionAdmission(subscription_uuid, _admission_outcome(row)) if row is not None else None
