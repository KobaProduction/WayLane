"""Typed MCP proposal schema; credential-bearing input and mutator tools are not available."""

import time
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

from app.core_editor_draft.domain import DraftConflict
from app.db import GetDB

from ..application.changes import stage_assignment, stage_reload_grace
from ..domain.access import Principal, ToolRejected
from ..domain.changes import AssignmentChange, GraceChange, StageConflict
from .approvals import persist_grace_proposal
from .changes import SqlChangePreview
from .tool_spec import ToolSpec


class GraceArguments(BaseModel):
    model_config = ConfigDict(extra="forbid")
    config_id: UUID
    expected_revision: int = Field(strict=True, ge=1, le=2_147_483_647)
    seconds: int | None = Field(strict=True, ge=0, le=86400)


class AssignmentArguments(BaseModel):
    model_config = ConfigDict(extra="forbid")
    config_id: UUID
    node_uuid: UUID
    expected_revision: int = Field(strict=True, ge=1, le=2_147_483_647)
    expected_generation: int = Field(strict=True, ge=1, le=2_147_483_647)
    expected_profile_revision: int = Field(strict=True, ge=0, le=2_147_483_647)


async def _grace(actor: Principal, args: GraceArguments) -> dict:
    request = GraceChange(**args.model_dump())
    async with GetDB() as db:
        try:
            proposal = await stage_reload_grace(SqlChangePreview(db), actor, request, int(time.time()))
            return await persist_grace_proposal(db, actor, proposal, lambda: int(time.time()))
        except ToolRejected:
            raise
        except (DraftConflict, StageConflict):
            raise ToolRejected("stage_conflict") from None
        except ValueError:
            raise ToolRejected("validation_failed") from None


async def _assignment(actor: Principal, args: AssignmentArguments) -> dict:
    request = AssignmentChange(**args.model_dump())
    async with GetDB() as db:
        try:
            return await stage_assignment(SqlChangePreview(db), actor, request, int(time.time()))
        except (DraftConflict, StageConflict):
            raise ToolRejected("stage_conflict") from None
        except ValueError:
            raise ToolRejected("validation_failed") from None


def change_tools() -> tuple[ToolSpec, ...]:
    return (
        ToolSpec("stage_blazecore_reload_grace",
                 "Stage a revision-bound BlazeCore reload grace proposal for the panel owner. Null restores the default. No runtime apply.",
                 GraceArguments, _grace, (("stage", "core"),), read_only=False),
        ToolSpec("stage_blazecore_assignment",
                 "Review an offline candidate for a managed Node. No online check, queue, approval or apply.",
                 AssignmentArguments, _assignment, (("stage", "core"), ("stage", "node"))),
    )
