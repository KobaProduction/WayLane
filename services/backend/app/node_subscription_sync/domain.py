"""Reconcile generation and explicit runtime action rules, without persistence or credentials."""

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Literal, NotRequired, TypedDict

MANUAL_SYNC_ACTION = "sync_users"
MANUAL_SYNC_CAPABILITY = "xray.managed-subscription-sync.v1"
EXPLICIT_RUNTIME_ACTIONS = frozenset({"deploy", "update", "restart"})
MAX_SYNC_GENERATION = (1 << 31) - 1
_NODE_LEASE = timedelta(seconds=90)


class ReconcileConflict(ValueError):
    """The eligible batch is unbounded or its generation is no longer current."""


def manual_sync_unsettled(action: str, status: str, generation: int, applied_generation: int | None) -> bool:
    return action == MANUAL_SYNC_ACTION and (status != "running" or generation != applied_generation)


@dataclass(frozen=True)
class Target:
    node: str
    generation: int
    applied_generation: int
    status: str
    action: str
    release_installing: bool = False
    runtime_changing: bool = False

    def next_action(self) -> str:
        if self.explicit_runtime_pending():
            return self.action
        return "reconfigure" if self.applied_generation > 0 else "deploy"

    def explicit_runtime_pending(self) -> bool:
        return self.defer_subscription_refresh() or (self.status == "pending" and self.action in EXPLICIT_RUNTIME_ACTIONS)

    def defer_subscription_refresh(self) -> bool:
        if self.status == "disabled" or self.runtime_changing:
            return True
        return self.release_installing or manual_sync_unsettled(
            self.action, self.status, self.generation, self.applied_generation,
        )


type ManualStatus = Literal["ready", "pending", "applied", "failed", "unsupported", "unavailable"]


class ManualSyncConflict(ValueError):
    """The confirmed observed Node state no longer permits a sync."""


class ManualSyncConfirmationRequired(ValueError):
    """An operator must confirm their observed Node and generation."""


@dataclass(frozen=True, slots=True)
class ManualSyncRequest:
    expected_generation: int
    expected_source_core_id: int | None
    confirmed: bool


@dataclass(frozen=True, slots=True)
class ManualSnapshot:
    source_core_id: int | None
    generation: int | None
    applied_generation: int | None
    runtime_status: str | None
    action: str | None
    reported_at: datetime | None
    last_seen_at: datetime | None
    approved: bool
    supported: bool
    managed: bool
    configured: bool
    lifecycle_active: bool


class ManualReadiness(TypedDict):
    node_uuid: str
    engine: Literal["xray"]
    source_core_id: int | None
    generation: int | None
    applied_generation: int | None
    status: ManualStatus
    reason: NotRequired[str]


class ManualQueued(TypedDict):
    node_uuid: str
    engine: Literal["xray"]
    source_core_id: int | None
    generation: int
    status: Literal["queued"]


def _recent(seen: datetime | None, now: datetime) -> bool:
    if seen is None:
        return False
    if seen.tzinfo is None:
        seen = seen.replace(tzinfo=UTC)
    return seen >= now - _NODE_LEASE


def _runtime_blocker(current: ManualSnapshot, now: datetime) -> str | None:
    if not _recent(current.last_seen_at, now):
        return "node_offline"
    if current.lifecycle_active:
        return "node_busy"
    if not current.configured or current.generation is None or current.generation < 1:
        return "not_configured"
    if current.runtime_status != "running" or current.generation != current.applied_generation or current.action == "stop":
        return "runtime_unsettled"
    if current.generation >= MAX_SYNC_GENERATION:
        return "generation_exhausted"
    return None


def _readiness(current: ManualSnapshot | None, now: datetime) -> tuple[ManualStatus, str | None]:
    if current is None or not current.approved:
        return "unavailable", "node_not_approved"
    if not current.supported:
        return "unsupported", "capability_missing"
    if not current.managed:
        return "unsupported", "no_managed_inbounds"
    if current.action == MANUAL_SYNC_ACTION:
        if current.runtime_status == "pending":
            return "pending", None
        if current.runtime_status in {"error", "requires_restart"} and current.reported_at is not None:
            return "failed", current.runtime_status
    if reason := _runtime_blocker(current, now):
        return "unavailable", reason
    if current.action == MANUAL_SYNC_ACTION:
        if current.reported_at is None:
            return "unavailable", "report_missing"
        return "applied", None
    return "ready", None


def manual_readiness(node: str, current: ManualSnapshot | None, now: datetime) -> ManualReadiness:
    state, reason = _readiness(current, now)
    response: ManualReadiness = {
        "node_uuid": node, "engine": "xray", "status": state,
        "source_core_id": current.source_core_id if current else None,
        "generation": current.generation if current else None,
        "applied_generation": current.applied_generation if current else None,
    }
    if reason is not None:
        response["reason"] = reason
    return response


def prepare_manual_sync(
    node: str, current: ManualSnapshot | None, request: ManualSyncRequest, now: datetime,
) -> ManualQueued:
    if current is None or (current.generation, current.source_core_id) != (
        request.expected_generation, request.expected_source_core_id,
    ):
        raise ManualSyncConflict("Reload the Node generation and Xray source before synchronizing subscriptions")
    if _readiness(current, now)[0] not in {"ready", "applied"}:
        raise ManualSyncConflict("This managed Xray Node is not ready to synchronize subscriptions")
    return {"node_uuid": node, "engine": "xray", "source_core_id": current.source_core_id,
            "generation": request.expected_generation + 1, "status": "queued"}
