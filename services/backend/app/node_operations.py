"""Single operator-owned lifecycle lane for the replaceable inner WayLane Node.

The stable Agent's private Unix API is the only Docker owner. This module
stores sanitized operation generations and never executes Docker or stores a
Node enrollment credential. Operator input is restricted to official digests.
"""
from __future__ import annotations

import re
from datetime import UTC, datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.base import begin_immediate_if_sqlite
from app.db.models import node_agent_operations
from app.node_image_repositories import valid_pinned_image
from app.node_lifecycle.application import accept_report, complete_authenticated_reconnect, expire_abandoned
from app.node_lifecycle.domain import (
    ACTIVE_STATUSES,
    Expiration,
    ExpiryCandidate,
    ReconnectCompletion,
    Report,
    ReportState,
)

OP_ID_PATTERN = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
PHASES = frozenset({"queued", "pulling", "replacing", "awaiting_wss", "rollback", "rollback_verify",
                    "interrupted", "completed", "request", "reconnecting"})
ERROR_CODES = frozenset({"image_unavailable", "replacement_failed", "wss_ready_timeout",
                         "rollback_failed", "agent_restarted_during_update",
                         "private_agent_unavailable", "reconnect_failed", "request_uncertain", "node_report_timeout", "rollback_unverified"})


class NodeOperationInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    action: Literal["update", "reconnect"]
    expected_generation: int = Field(ge=0)
    image: str | None = None

    @field_validator("image")
    @classmethod
    def official_immutable_image(cls, value: str | None) -> str | None:
        if value is not None and not valid_pinned_image(value):
            raise ValueError("Approved immutable WayLane Node digest required")
        return value


class NodeOperationReport(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation_id: UUID
    image: str | None = None
    previous_image: str | None = None
    status: Literal["queued", "running", "succeeded", "failed", "rolled_back"]
    phase: str = Field(min_length=1, max_length=32)
    progress: int = Field(ge=0, le=100)
    error_code: str | None = None

    @field_validator("image", "previous_image")
    @classmethod
    def known_images(cls, value: str | None) -> str | None:
        if value not in (None, "", "waylane-node-seed:bootstrap") and not valid_pinned_image(value):
            raise ValueError("Untrusted release image in Agent report")
        return value or None

    @field_validator("phase")
    @classmethod
    def known_phase(cls, value: str) -> str:
        if value not in PHASES:
            raise ValueError("Untrusted release phase")
        return value

    @field_validator("error_code")
    @classmethod
    def known_error(cls, value: str | None) -> str | None:
        if value and value not in ERROR_CODES:
            raise ValueError("Untrusted release error code")
        return value or None


class _SQLRuntimeLifecycle:
    def __init__(self, db: AsyncSession):
        self.db = db

    async def expiry_candidate(self, node: str) -> ExpiryCandidate | None:
        row = (await self.db.execute(
            select(node_agent_operations.c.status, node_agent_operations.c.created_at)
            .where(node_agent_operations.c.node_uuid == node)
        )).one_or_none()
        return ExpiryCandidate(row.status, row.created_at) if row is not None else None

    async def expire_if_stale(self, node: str, change: Expiration) -> bool:
        fields = node_agent_operations.c
        changed = await self.db.execute(
            update(node_agent_operations)
            .where(fields.node_uuid == node, fields.status.in_(tuple(ACTIVE_STATUSES)), fields.created_at < change.cutoff)
            .values(**change.values())
        )
        return bool(changed.rowcount)

    async def finish_reconnect(self, node: str, change: ReconnectCompletion) -> None:
        action, status, phase = change.expected()
        fields = node_agent_operations.c
        await self.db.execute(
            update(node_agent_operations)
            .where(fields.node_uuid == node, fields.action == action, fields.status == status, fields.phase == phase)
            .values(**change.values())
        )

    async def commit(self) -> None:
        await self.db.commit()


async def expire_stale_node_operation(db: AsyncSession, node_uuid: str) -> bool:
    """Expire abandoned release commands without acquiring a write lock normally."""
    return await expire_abandoned(_SQLRuntimeLifecycle(db), node_uuid, lambda: datetime.now(UTC))


def as_dict(row) -> dict:
    if row is None:
        return {"generation": 0, "status": "idle", "action": None,
                "operation_id": None, "progress": 0, "phase": "idle", "error_code": None,
                "image": None, "previous_image": None}
    return {field: row[field] for field in (
        "operation_id", "generation", "action", "image", "previous_image",
        "status", "phase", "progress", "error_code", "created_at",
        "updated_at", "reported_at")}


class _SQLReports:
    def __init__(self, db: AsyncSession):
        self.db = db

    async def lock_and_read(self, node: str):
        await begin_immediate_if_sqlite(self.db)
        fields = node_agent_operations.c
        query = select(fields.operation_id, fields.generation, fields.status, fields.action, fields.image,
                       fields.progress).where(fields.node_uuid == node).with_for_update()
        row = (await self.db.execute(query)).one_or_none()
        return ReportState(*row) if row is not None else None

    async def write_and_commit(self, report: Report):
        await self.db.execute(update(node_agent_operations).where(
            node_agent_operations.c.node_uuid == report.node,
            node_agent_operations.c.operation_id == report.operation_id,
        ).values(status=report.status, phase=report.phase, progress=report.progress, error_code=report.error_code,
                 previous_image=report.previous_image, reported_at=datetime.now(UTC), updated_at=datetime.now(UTC)))
        await self.db.commit()


async def accept_node_operation_report(db: AsyncSession, node_uuid: str,
                                       generation: int, report: NodeOperationReport) -> bool:
    return await accept_report(_SQLReports(db), Report(
        node_uuid, str(report.operation_id), generation, report.image, report.status,
        report.phase, report.progress, report.error_code, report.previous_image,
    ))


async def complete_node_reconnect(db: AsyncSession, node_uuid: str) -> None:
    await complete_authenticated_reconnect(_SQLRuntimeLifecycle(db), node_uuid, lambda: datetime.now(UTC))
