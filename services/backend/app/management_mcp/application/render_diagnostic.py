"""Check both managed records first, then run a fixture-only renderer with no record data."""

from collections.abc import Awaitable, Callable
from typing import Protocol
from uuid import UUID

from app.management_mcp.domain.access import Principal, ToolRejected
from app.management_mcp.domain.inspection import NodeReadiness, SubscriptionAdmission
from app.management_mcp.domain.render_diagnostic import FormatOutcome, PreviewFormat, RenderDiagnosticReport


class RenderContext(Protocol):
    async def admission(self, subscription_uuid: UUID) -> SubscriptionAdmission | None: ...
    async def readiness(self, node_uuid: UUID) -> NodeReadiness | None: ...


type FormatProbe = Callable[[PreviewFormat], Awaitable[bool]]


async def render_diagnostic(
    context: RenderContext,
    synthetic_probe: FormatProbe,
    principal: Principal,
    subscription_uuid: UUID,
    node_uuid: UUID,
    format_name: PreviewFormat,
) -> RenderDiagnosticReport:
    principal.require("diagnose", "subscription", str(subscription_uuid))
    principal.require("diagnose", "node", str(node_uuid))
    admission = await context.admission(subscription_uuid)
    node = await context.readiness(node_uuid)
    if admission is None or node is None:
        raise ToolRejected("not_found")
    outcome: FormatOutcome = "skipped_local_denial"
    if admission.outcome == "local_gates_allow":
        outcome = "passed" if await synthetic_probe(format_name) else "failed"
    return RenderDiagnosticReport(
        format_name,
        "application/json",
        outcome,
        admission.outcome,
        node.snapshot.status,
        node.heartbeat_fresh,
        node.snapshot.supports_xray,
    )
