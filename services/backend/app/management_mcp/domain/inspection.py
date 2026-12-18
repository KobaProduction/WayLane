"""Safe, serializable results for scoped read and snapshot diagnostics."""

from dataclasses import dataclass
from datetime import datetime
from typing import Literal
from uuid import UUID

from .access import canonical_core

type Engine = Literal["xray", "blazecore"]
type NodeStatus = Literal["approved", "pending", "revoked", "unknown"]
type SubscriptionStatus = Literal["active", "disabled", "limited", "expired", "on_hold"]
type AdmissionOutcome = Literal[
    "local_gates_allow", "access_denied", "subscription_expired", "traffic_limit", "payment_required",
    "commercial_denied",
]


class ResourceUnavailable(Exception):
    """The target does not exist or is unavailable for inspection."""


@dataclass(frozen=True)
class CoreTarget:
    engine: Engine
    identifier: int | UUID

    @classmethod
    def from_key(cls, key: str) -> CoreTarget:
        if not canonical_core(key):
            raise ValueError("Invalid core identifier")
        engine, _, identifier = key.partition(":")
        return cls("xray", int(identifier)) if engine == "xray" else cls("blazecore", UUID(identifier))

    @property
    def key(self) -> str:
        return f"{self.engine}:{self.identifier}"


@dataclass(frozen=True)
class CoreRevision:
    revision: int
    created_at: datetime


@dataclass(frozen=True)
class CoreView:
    core_key: str
    revision: int
    archived_revisions: tuple[CoreRevision, ...]


@dataclass(frozen=True)
class CoreValidation:
    core_key: str
    current_revision: int
    outcome: Literal["valid", "invalid", "stale", "unsupported"]
    mode: Literal["offline_schema"] = "offline_schema"
    live_verified: Literal[False] = False


@dataclass(frozen=True)
class CoreAssignmentView:
    core_key: str
    node_uuid: UUID
    assigned: bool
    recorded_applied: bool
    mode: Literal["persisted_state"] = "persisted_state"
    live_verified: Literal[False] = False


@dataclass(frozen=True)
class NodeView:
    node_uuid: UUID
    status: NodeStatus
    last_seen_at: datetime | None
    supports_xray: bool
    supports_blazecore: bool
    supports_blazecore_hot_reload: bool


@dataclass(frozen=True)
class NodeReadiness:
    snapshot: NodeView
    heartbeat_fresh: bool
    mode: Literal["recorded_heartbeat"] = "recorded_heartbeat"
    live_verified: Literal[False] = False


@dataclass(frozen=True)
class SubscriptionView:
    subscription_uuid: UUID
    status: SubscriptionStatus


@dataclass(frozen=True)
class SubscriptionAdmission:
    subscription_uuid: UUID
    outcome: AdmissionOutcome
    mode: Literal["local_admission_only"] = "local_admission_only"
    live_verified: Literal[False] = False
