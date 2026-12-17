"""Credential-free state for rotation delivery, independent of SQL and HTTP."""

from dataclasses import dataclass
from datetime import datetime, timedelta


@dataclass(frozen=True)
class Target:
    generation: int
    status: str
    action: str
    configured: bool
    approved: bool

    @property
    def stopped(self) -> bool:
        return not self.configured or not self.approved or self.status == "stopped" or self.action == "stop"

    @property
    def busy(self) -> bool:
        return self.status == "pending"


@dataclass(frozen=True)
class Deferred:
    preset: str
    attempts: int


@dataclass(frozen=True)
class Dispatch:
    bound: int
    queued: int
    deferred: int


def retry_at(now: datetime, attempts: int) -> datetime:
    return now + timedelta(seconds=min(300, 5 * 2 ** min(attempts, 6)))
