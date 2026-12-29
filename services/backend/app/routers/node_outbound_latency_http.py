"""One bounded probe of a deployed revision. The URL is owned by Node."""

from time import time
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy.ext.asyncio import AsyncSession

from app.core_runtime.adapters import node_commands as runtime
from app.db.base import get_db
from app.nats.node_presence import subscribe

from .authentication import require_permission

router = APIRouter()
Tag = Annotated[str, Field(strict=True, min_length=1, max_length=128, pattern=r"^[^/\x00-\x1f]+$")]


class LatencyRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    engine: Literal["xray", "blazecore"]
    expected_generation: int = Field(strict=True, ge=1, lt=2147483647)
    config_id: str = Field(strict=True, min_length=1, max_length=36)
    source_revision: int | None = Field(default=None, strict=True, ge=1)
    tags: list[Tag] = Field(min_length=1, max_length=4)
    timeout: int = Field(default=5, strict=True, ge=1, le=15)

    @field_validator("tags")
    @classmethod
    def validate_tags(cls, tags: list[str]) -> list[str]:
        if len(set(tags)) != len(tags) or any(t in (".", "..") or t != t.strip() for t in tags):
            raise ValueError("Expected distinct outbound tags")
        return tags


class Measurement(BaseModel):
    tag: str
    delay_ms: int | None


async def _wait(db, node, command, listener):
    while command and command["status"] in {"pending", "sent"}:
        remaining = command["expires_at"] - time()
        if remaining <= 0:
            raise HTTPException(504, {"code": "latency_timeout"})
        await listener.changes(remaining)
        command = await runtime.lookup(db, node, "latency", command["operation_id"])
        await db.rollback()
    if not command or command["status"] != "ok":
        raise HTTPException(409, {"code": "latency_unavailable"})
    return command["events"]


@router.post("/latency", dependencies=[
    Depends(require_permission("nodes", "read")), Depends(require_permission("nodes", "stats")),
    Depends(require_permission("cores", "read")),
])
async def outbound_latency(node_uuid: UUID, body: LatencyRequest, db: AsyncSession = Depends(get_db)) -> list[Measurement]:
    node = str(node_uuid)
    with subscribe(node, "runtime") as listener:
        try:
            command = await runtime.enqueue(db, node, body.engine, "latency", body.expected_generation, body.model_dump())
        except runtime.Conflict as exc:
            raise HTTPException(409, {"code": str(exc)}) from exc
        return await _wait(db, node, command, listener)
