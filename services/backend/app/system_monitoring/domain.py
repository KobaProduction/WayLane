from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Literal

NODE_HEARTBEAT_MAX_AGE = timedelta(seconds=90)
SUBSCRIPTION_ONLINE_WINDOW = timedelta(minutes=2)


@dataclass(frozen=True)
class MetricsSubject:
    admin_id: int | None
    used_traffic: int


@dataclass(frozen=True)
class MetricsViewer:
    subject: MetricsSubject
    is_owner: bool
    may_read_admins: bool
    may_read_all_subscriptions: bool


@dataclass(frozen=True)
class SubscriptionCounts:
    total: int
    online: int
    active: int
    disabled: int
    expired: int
    limited: int
    on_hold: int


@dataclass(frozen=True)
class Bandwidth:
    incoming: int
    outgoing: int


@dataclass(frozen=True)
class SubscriptionMetrics:
    counts: SubscriptionCounts
    bandwidth: Bandwidth


@dataclass(frozen=True)
class WorkerStatus:
    status: Literal["disabled", "ok", "down"]
    response_time_ms: int | None = None
    error: str | None = None


@dataclass(frozen=True)
class WorkerStatuses:
    scheduler: WorkerStatus
    node: WorkerStatus


@dataclass(frozen=True)
class NodeHeartbeat:
    status: str
    last_seen_at: datetime | None


def select_metrics_scope(viewer: MetricsViewer, username: str | None) -> Literal["self", "global", "named"]:
    if username:
        return "named" if viewer.is_owner or viewer.may_read_admins else "self"
    return "global" if viewer.is_owner or viewer.may_read_all_subscriptions else "self"


def node_heartbeat_status(registrations: list[NodeHeartbeat], cutoff: datetime) -> WorkerStatus:
    approved = [row for row in registrations if row.status == "approved"]
    if not approved:
        return WorkerStatus("disabled", error="No approved WayLane Nodes")
    if all(_heartbeat_is_recent(row.last_seen_at, cutoff) for row in approved):
        return WorkerStatus("ok")
    return WorkerStatus("down", error="One or more approved Nodes have stale WSS telemetry")


def _heartbeat_is_recent(last_seen_at: datetime | None, cutoff: datetime) -> bool:
    if last_seen_at is None:
        return False
    if last_seen_at.tzinfo is None:
        return last_seen_at.replace(tzinfo=UTC) >= cutoff
    return last_seen_at.astimezone(UTC) >= cutoff


@dataclass
class MemoryStat:
    total: int
    used: int
    free: int


@dataclass
class CPUStat:
    cores: int
    percent: float


@dataclass
class DiskStat:
    total: int
    used: int
    free: int
