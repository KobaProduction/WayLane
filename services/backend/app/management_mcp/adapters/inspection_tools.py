"""Closed schemas and read-only wiring for the inspection use cases."""

from collections.abc import Awaitable, Callable
from typing import Annotated
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter, field_validator

from app.db.base import GetDB
from app.management_mcp.adapters.inspection import SqlInspection
from app.management_mcp.adapters.tool_spec import ToolSpec
from app.management_mcp.application.inspection import Inspection
from app.management_mcp.domain.access import Principal, ToolRejected, canonical_core
from app.management_mcp.domain.inspection import CoreTarget, ResourceUnavailable

type CoreKey = Annotated[str, Field(strict=True, max_length=46)]
type RegisteredId = Annotated[
    str, Field(strict=True, pattern=r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$"),
]


class InspectionInput(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)


class CoreInput(InspectionInput):
    core_key: CoreKey

    @field_validator("core_key")
    @classmethod
    def managed_core(cls, key: str) -> str:
        if not canonical_core(key):
            raise ValueError("Invalid core identifier")
        return key

    def target(self) -> CoreTarget:
        return CoreTarget.from_key(self.core_key)


class ValidateCoreInput(CoreInput):
    revision: int = Field(strict=True, ge=1, le=2**31 - 1)


class NodeInput(InspectionInput):
    node_uuid: RegisteredId


class AssignmentInput(CoreInput):
    node_uuid: RegisteredId


class SubscriptionInput(InspectionInput):
    subscription_uuid: RegisteredId


async def _inspect[Result](
    operation: Callable[[Inspection], Awaitable[Result]],
) -> dict:
    try:
        async with GetDB() as db:
            result = await operation(Inspection(SqlInspection(db)))
    except ResourceUnavailable:
        raise ToolRejected("not_found") from None
    return TypeAdapter(type(result)).dump_python(result, mode="json")


async def _core(principal: Principal, args: CoreInput) -> dict:
    return await _inspect(lambda service: service.inspect_core(principal, args.target()))


async def _validate(principal: Principal, args: ValidateCoreInput) -> dict:
    return await _inspect(lambda service: service.validate_core(principal, args.target(), args.revision))


async def _assignment(principal: Principal, args: AssignmentInput) -> dict:
    return await _inspect(lambda service: service.inspect_assignment(principal, args.target(), UUID(args.node_uuid)))


async def _node(principal: Principal, args: NodeInput) -> dict:
    return await _inspect(lambda service: service.inspect_node(principal, UUID(args.node_uuid)))


async def _readiness(principal: Principal, args: NodeInput) -> dict:
    return await _inspect(lambda service: service.check_node(principal, UUID(args.node_uuid)))


async def _subscription(principal: Principal, args: SubscriptionInput) -> dict:
    return await _inspect(lambda service: service.inspect_subscription(principal, UUID(args.subscription_uuid)))


async def _admission(principal: Principal, args: SubscriptionInput) -> dict:
    return await _inspect(lambda service: service.check_subscription(principal, UUID(args.subscription_uuid)))


def inspection_tools() -> tuple[ToolSpec, ...]:
    return (
        ToolSpec("inspect_core", "Read a permitted core's current and archived revision numbers.",
                 CoreInput, _core, (("read", "core"),)),
        ToolSpec("validate_saved_core", "Check a saved revision offline; not engine or node execution.",
                 ValidateCoreInput, _validate, (("diagnose", "core"),)),
        ToolSpec("inspect_core_assignment", "Check the recorded assignment for one permitted core and node pair.",
                 AssignmentInput, _assignment, (("read", "core"), ("read", "node"))),
        ToolSpec("inspect_node", "Read a permitted node's registration and advertised engine capabilities.",
                 NodeInput, _node, (("read", "node"),)),
        ToolSpec("check_node_readiness", "Check last recorded heartbeat and capabilities without contacting the node.",
                 NodeInput, _readiness, (("diagnose", "node"),)),
        ToolSpec("inspect_subscription", "Read a permitted internal subscription's status without credentials.",
                 SubscriptionInput, _subscription, (("read", "subscription"),)),
        ToolSpec("check_subscription_admission", "Evaluate local admission only; no rendering, webhooks or live check.",
                 SubscriptionInput, _admission, (("diagnose", "subscription"),)),
    )
