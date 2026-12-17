"""State and immutable inputs for operator-scoped Node lifecycle admission."""

from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Literal

Action = Literal["update", "reconnect"]
ACTIVE_STATUSES = frozenset({"pending", "queued", "running"})
TERMINAL_STATUSES = frozenset({"succeeded", "failed", "rolled_back"})
PHASES = frozenset({"queued", "pulling", "replacing", "awaiting_wss", "rollback", "rollback_verify",
                    "interrupted", "completed", "request", "reconnecting"})
ERROR_CODES = frozenset({"image_unavailable", "replacement_failed", "wss_ready_timeout",
                         "rollback_failed", "agent_restarted_during_update",
                         "private_agent_unavailable", "reconnect_failed", "request_uncertain", "node_report_timeout", "rollback_unverified"})


MAX_OPERATION_AGE = timedelta(minutes=10)
HEARTBEAT_AGE = timedelta(seconds=90)


class InvalidOperation(ValueError):
    """The operator request cannot be executed as given."""


class Conflict(ValueError):
    """The node or generation cannot accept a new request."""


@dataclass(frozen=True)
class Request:
    node: str
    action: Action
    expected_generation: int
    image: str | None


@dataclass(frozen=True)
class Node:
    approved: bool
    capabilities: tuple[str, ...]
    last_seen: datetime | None


@dataclass(frozen=True)
class Current:
    generation: int
    status: str
    created_at: datetime


@dataclass(frozen=True)
class Pending:
    operation_id: str
    generation: int
    action: Action
    image: str | None
    now: datetime

    def values(self):
        return {"operation_id": self.operation_id, "generation": self.generation, "action": self.action,
                "image": self.image, "previous_image": None, "status": "pending", "phase": "queued",
                "progress": 0, "error_code": None, "created_at": self.now, "updated_at": self.now,
                "reported_at": None}


def has_image_for_action(request: Request):
    if request.action == "update" and request.image is None:
        raise InvalidOperation("An approved immutable Node image is required")
    if request.action == "reconnect" and request.image is not None:
        raise InvalidOperation("Reconnect must not replace the Node image")


def approved_node(node: Node | None) -> Node:
    if node is None or not node.approved:
        raise Conflict("Node must be approved")
    return node


def negotiated(request: Request, node: Node):
    capability = "node.release.v1" if request.action == "update" else "node.reconnect.v1"
    if capability not in node.capabilities:
        raise Conflict("Node has not negotiated the private Agent lifecycle capability")


def fresh(node: Node, now: Callable[[], datetime]):
    if node.last_seen is None or utc(node.last_seen) < now() - HEARTBEAT_AGE:
        raise Conflict("Node WSS heartbeat is not fresh")


def utc(value: datetime) -> datetime:
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value


def expired(current: Current, now: datetime):
    return before_cutoff(current.created_at, now - MAX_OPERATION_AGE)


def before_cutoff(created_at: datetime, cutoff: datetime) -> bool:
    return utc(created_at) < cutoff


@dataclass(frozen=True)
class ExpiryCandidate:
    status: str
    created_at: datetime


@dataclass(frozen=True)
class Expiration:
    cutoff: datetime
    updated_at: datetime

    def values(self):
        return timeout_values(self.updated_at)


def timeout_values(updated_at: datetime):
    return {
        "status": "failed", "phase": "expired", "progress": 100,
        "error_code": "node_report_timeout", "updated_at": updated_at,
    }


@dataclass(frozen=True)
class ReconnectCompletion:
    updated_at: datetime
    reported_at: datetime

    def expected(self) -> tuple[str, str, str]:
        return "reconnect", "running", "reconnecting"

    def values(self):
        return {
            "status": "succeeded", "phase": "completed", "progress": 100,
            "updated_at": self.updated_at, "reported_at": self.reported_at,
        }


def next_generation(request: Request, current: Current | None, abandoned: bool) -> int:
    generation = current.generation if current else 0
    if generation != request.expected_generation:
        raise Conflict("Node operation generation changed; reload status")
    if current and current.status in ACTIVE_STATUSES and not abandoned:
        raise Conflict("Another Node lifecycle operation is active")
    return generation + 1


@dataclass(frozen=True)
class Report:
    node: str
    operation_id: str
    generation: int
    image: str | None
    status: str
    phase: str
    progress: int
    error_code: str | None
    previous_image: str | None


@dataclass(frozen=True)
class ReportState:
    operation_id: str
    generation: int
    status: str
    action: str
    image: str | None
    progress: int


def admits_report(current: ReportState | None, report: Report) -> bool:
    if current is None or current.operation_id != report.operation_id:
        return False
    if report.generation not in (0, current.generation) or current.status in TERMINAL_STATUSES:
        return False
    if current.action == "update":
        if current.image != report.image:
            return False
    elif report.phase not in {"reconnecting", "completed"}:
        return False
    return report.progress >= current.progress or report.status in TERMINAL_STATUSES
