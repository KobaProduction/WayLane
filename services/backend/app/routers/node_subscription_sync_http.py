"""One confirmed, scoped managed-Xray subscription refresh on an enrolled Node."""

from datetime import UTC, datetime
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.base import get_db
from app.node_subscription_sync.adapters import SqlManualSync
from app.node_subscription_sync.application import queue_manual_sync, read_manual_sync
from app.node_subscription_sync.domain import (
    MAX_SYNC_GENERATION,
    ManualQueued,
    ManualReadiness,
    ManualSyncConfirmationRequired,
    ManualSyncConflict,
    ManualSyncRequest,
)

from .authentication import require_permission, require_scope_all

router = APIRouter(dependencies=[
    Depends(require_permission("nodes", "update_core")),
    Depends(require_scope_all("subscriptions", "read")),
])
_PATH = "/{node_uuid}/xray/subscriptions/sync"


class ManualSyncInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_generation: int = Field(strict=True, ge=1, le=MAX_SYNC_GENERATION)
    expected_source_core_id: Annotated[int, Field(strict=True, ge=1)] | None
    confirmed: bool = Field(strict=True)


@router.get(_PATH, response_model=ManualReadiness)
async def read_node_subscription_sync(node_uuid: UUID, db: AsyncSession = Depends(get_db)):
    """Read current eligibility and only acknowledge an actually reported generation."""
    return await read_manual_sync(SqlManualSync(db), str(node_uuid), datetime.now(UTC))


@router.post(_PATH, status_code=status.HTTP_202_ACCEPTED, response_model=ManualQueued)
async def queue_node_subscription_sync(
    node_uuid: UUID, body: ManualSyncInput, db: AsyncSession = Depends(get_db),
):
    """Queue Xray client deltas only; a 202 does not report runtime success."""
    request = ManualSyncRequest(body.expected_generation, body.expected_source_core_id, body.confirmed)
    try:
        return await queue_manual_sync(SqlManualSync(db), str(node_uuid), request, datetime.now(UTC))
    except ManualSyncConfirmationRequired as exc:
        raise HTTPException(422, str(exc)) from exc
    except ManualSyncConflict as exc:
        raise HTTPException(409, str(exc)) from exc
