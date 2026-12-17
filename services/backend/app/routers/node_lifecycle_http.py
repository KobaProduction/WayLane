"""Compose the existing operator endpoint without binding Node WSS transport."""

from datetime import UTC, datetime
from uuid import uuid4

from fastapi import HTTPException

from app.node_image_repositories import GHCR_NODE_REPOSITORY, image_repository
from app.node_lifecycle.adapters import SQLQueueStore
from app.node_lifecycle.application import QueueOperation
from app.node_lifecycle.domain import Conflict, InvalidOperation, Request


async def queue_node_operation(db, node, body):
    service = QueueOperation(
        SQLQueueStore(db), lambda: datetime.now(UTC), lambda: str(uuid4()), image_repository, GHCR_NODE_REPOSITORY,
    )
    try:
        return await service.run(Request(str(node), body.action, body.expected_generation, body.image))
    except InvalidOperation as exc:
        raise HTTPException(422, str(exc)) from exc
    except Conflict as exc:
        raise HTTPException(409, str(exc)) from exc
