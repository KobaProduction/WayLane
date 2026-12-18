"""Agent operations check the exact resource grant before reaching any repository."""

from uuid import UUID

from app.management_mcp.domain.access import Principal
from app.management_mcp.domain.inspection import (
    CoreAssignmentView,
    CoreTarget,
    CoreValidation,
    CoreView,
    NodeReadiness,
    NodeView,
    ResourceUnavailable,
    SubscriptionAdmission,
    SubscriptionView,
)
from app.management_mcp.ports.inspection import InspectionStore


def _present[Result](result: Result | None) -> Result:
    if result is None:
        raise ResourceUnavailable("Resource unavailable")
    return result


class Inspection:
    def __init__(self, source: InspectionStore) -> None:
        self.source = source

    async def inspect_core(self, principal: Principal, target: CoreTarget) -> CoreView:
        principal.require("read", "core", target.key)
        return _present(await self.source.core(target))

    async def validate_core(self, principal: Principal, target: CoreTarget, revision: int) -> CoreValidation:
        principal.require("diagnose", "core", target.key)
        return _present(await self.source.validate(target, revision))

    async def inspect_assignment(self, principal: Principal, target: CoreTarget, node_uuid: UUID) -> CoreAssignmentView:
        principal.require("read", "core", target.key)
        principal.require("read", "node", str(node_uuid))
        return await self.source.assignment(target, node_uuid)

    async def inspect_node(self, principal: Principal, node_uuid: UUID) -> NodeView:
        principal.require("read", "node", str(node_uuid))
        return _present(await self.source.node(node_uuid))

    async def check_node(self, principal: Principal, node_uuid: UUID) -> NodeReadiness:
        principal.require("diagnose", "node", str(node_uuid))
        return _present(await self.source.readiness(node_uuid))

    async def inspect_subscription(self, principal: Principal, subscription_uuid: UUID) -> SubscriptionView:
        principal.require("read", "subscription", str(subscription_uuid))
        return _present(await self.source.subscription(subscription_uuid))

    async def check_subscription(self, principal: Principal, subscription_uuid: UUID) -> SubscriptionAdmission:
        principal.require("diagnose", "subscription", str(subscription_uuid))
        return _present(await self.source.admission(subscription_uuid))
