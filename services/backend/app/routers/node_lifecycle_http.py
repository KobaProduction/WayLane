"""Compose the existing operator endpoint without binding Node WSS transport."""

from datetime import UTC, datetime
from typing import Literal
from uuid import uuid4

from fastapi import HTTPException
from pydantic import BaseModel, field_serializer
from sqlalchemy import select

from app.db.models import node_agent_registrations
from app.node_lifecycle.adapters import SQLQueueStore
from app.node_lifecycle.application import QueueOperation
from app.node_lifecycle.domain import Conflict, InvalidOperation, Request
from app.node_oci_settings.adapters.ghcr import AGENT_PULL_CAPABILITY, panel_key
from app.node_oci_settings.domain.images import GHCR_NODE_REPOSITORY, image_repository


class NodeOperationCommon(BaseModel):
    node_uuid: str
    operation_id: str | None
    generation: int
    action: Literal["update", "reconnect"] | None
    image: str | None
    previous_image: str | None
    phase: str
    progress: int
    error_code: str | None


class NodeOperationIdle(NodeOperationCommon):
    status: Literal["idle"]


class NodeOperationView(NodeOperationCommon):
    status: Literal["pending", "queued", "running", "succeeded", "failed", "rolled_back"]
    created_at: datetime
    updated_at: datetime
    reported_at: datetime | None

    @field_serializer("created_at", "updated_at", "reported_at", when_used="json")
    def iso_timestamp(self, value: datetime | None) -> str | None:
        # Keep the original FastAPI datetime JSON representation.
        return value.isoformat() if value is not None else None


class NodeOperationAccepted(NodeOperationView):
    status: Literal["pending"]


class NodeOperationInvalidFields(BaseModel):
    detail: dict[str, str]


class NodeOperationInvalid(BaseModel):
    detail: str | dict[str, str]


async def _check_private_pull(db, node, body):
    if body.action != "update" or image_repository(body.image) != GHCR_NODE_REPOSITORY:
        return
    if await panel_key(db) is None:
        return
    fields = node_agent_registrations.c
    capabilities = await db.scalar(select(fields.capabilities).where(fields.node_uuid == str(node)))
    if capabilities is not None and AGENT_PULL_CAPABILITY not in capabilities:
        raise HTTPException(409, "Node and Agent need GHCR pull support")


async def queue_node_operation(db, node, body):
    await _check_private_pull(db, node, body)
    service = QueueOperation(
        SQLQueueStore(db), lambda: datetime.now(UTC), lambda: str(uuid4()), image_repository, GHCR_NODE_REPOSITORY,
    )
    try:
        return await service.run(Request(str(node), body.action, body.expected_generation, body.image))
    except InvalidOperation as exc:
        raise HTTPException(422, str(exc)) from exc
    except Conflict as exc:
        raise HTTPException(409, str(exc)) from exc
