"""Progress and retry policy for durable, credential-free subscription admission refresh."""

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta


@dataclass(frozen=True, slots=True)
class Sweep:
    requested: int
    active: int
    completed: int
    cursor: str | None
    failures: int
    next_attempt: datetime | None

    def due(self, now: datetime) -> bool:
        deadline = self.next_attempt
        if deadline is not None and deadline.tzinfo is None:
            deadline = deadline.replace(tzinfo=UTC)
        return self.requested > self.completed and (deadline is None or deadline <= now)


@dataclass(frozen=True, slots=True)
class RefreshTarget:
    node_uuid: str
    generation: int
    action: str
    runtime_transition_pending: bool


@dataclass(frozen=True, slots=True)
class Deferred:
    node_uuid: str
    attempts: int


class ReconcilePageConflict(RuntimeError):
    """The desired generation could not be changed; keep the entire page pending."""


def retry_deadline(now: datetime, attempts: int) -> datetime:
    return now + timedelta(seconds=min(300, 5 * 2 ** min(max(attempts - 1, 0), 6)))
