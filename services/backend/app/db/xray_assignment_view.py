"""Shared SQL facts for Xray assignment admission and its operator projection."""

from sqlalchemy import select

from app.db.models import node_agent_operations, node_agent_registrations
from app.node_lifecycle.domain import ACTIVE_STATUSES


def xray_assignment_control_fields() -> tuple:
    """The non-public columns shared by the assignment list and locked approval."""
    node = node_agent_registrations
    lifecycle = select(1).where(
        node_agent_operations.c.node_uuid == node.c.node_uuid,
        node_agent_operations.c.status.in_(tuple(ACTIVE_STATUSES)),
    ).exists()
    return (node.c.status.label("registration_status"), node.c.capabilities, node.c.last_seen_at,
            lifecycle.label("lifecycle_active"))
