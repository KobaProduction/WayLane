"""Read-only ports; no runtime, network or change method is provided."""

from typing import Protocol
from uuid import UUID

from app.management_mcp.domain.inspection import (
    CoreAssignmentView,
    CoreTarget,
    CoreValidation,
    CoreView,
    NodeReadiness,
    NodeView,
    SubscriptionAdmission,
    SubscriptionView,
)


class InspectionStore(Protocol):
    async def core(self, target: CoreTarget) -> CoreView | None: ...
    async def validate(self, target: CoreTarget, revision: int) -> CoreValidation | None: ...
    async def assignment(self, target: CoreTarget, node_uuid: UUID) -> CoreAssignmentView: ...
    async def node(self, node_uuid: UUID) -> NodeView | None: ...
    async def readiness(self, node_uuid: UUID) -> NodeReadiness | None: ...
    async def subscription(self, subscription_uuid: UUID) -> SubscriptionView | None: ...
    async def admission(self, subscription_uuid: UUID) -> SubscriptionAdmission | None: ...
