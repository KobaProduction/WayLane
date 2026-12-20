from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Literal
from uuid import UUID

MAX_ATTEMPTS = 10
RETRY_BASE_SECONDS = 30
RETRY_MAX_SECONDS = 3600
RETRY_BATCH_LIMIT = 25
RETRY_CONCURRENCY = 4

DeliveryState = Literal["delivered", "failed", "exhausted"]


@dataclass(frozen=True)
class DeliverySettings:
    enabled: bool
    url: str | None
    allow_private_network: bool = False
    secret: str | None = field(default=None, repr=False)


@dataclass(frozen=True)
class AttemptClaim:
    event_id: str
    token: str = field(repr=False)
    now: datetime
    lease_until: datetime
    force: bool


@dataclass(frozen=True)
class ClaimedAttempt:
    payload: dict = field(repr=False)
    attempts: int


@dataclass(frozen=True)
class SendOutcome:
    ok: bool
    error: str | None


@dataclass(frozen=True)
class AttemptCompletion:
    status: DeliveryState
    error: str | None
    next_attempt_at: datetime | None
    delivered_at: datetime | None


@dataclass(frozen=True)
class PendingDeviceEvent:
    id: str
    kind: str
    subscription_uuid: UUID
    hwid: str | None = field(repr=False)
    payload: dict = field(repr=False)


def pending_event(
    identifier: str, kind: str, subscription_uuid: UUID, hwid: str | None,
    details: dict | None, now: datetime,
) -> PendingDeviceEvent:
    payload = {
        "id": identifier,
        "type": kind,
        "subscription_uuid": str(subscription_uuid),
        "details": details or {},
        "occurred_at": now.isoformat(),
    }
    return PendingDeviceEvent(identifier, kind, subscription_uuid, hwid, payload)


def retry_delay_seconds(attempts: int) -> int:
    """Deterministic exponential backoff; first failure waits 30 seconds."""
    return min(RETRY_MAX_SECONDS, RETRY_BASE_SECONDS * (2 ** max(0, attempts - 1)))


def complete_attempt(attempt: int, outcome: SendOutcome, now: datetime) -> AttemptCompletion:
    if outcome.ok:
        return AttemptCompletion("delivered", outcome.error, None, now)
    if attempt >= MAX_ATTEMPTS:
        return AttemptCompletion("exhausted", outcome.error, None, None)
    return AttemptCompletion("failed", outcome.error, now + timedelta(seconds=retry_delay_seconds(attempt)), None)


def bounded_retry_limit(limit: int) -> int:
    return max(1, min(limit, 100))


def batch_counts(selected: int, delivered: int) -> dict[str, int]:
    return {"selected": selected, "delivered": delivered, "failed": selected - delivered}
