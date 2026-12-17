"""Notification identity rules, independent of any worker, clock or claim store."""

import hashlib
from dataclasses import dataclass, replace
from datetime import datetime
from enum import StrEnum
from typing import Any
from uuid import UUID

DEDUP_WINDOW_SECONDS = 15.0


def notification_fingerprint(event_name: str, args: tuple[Any, ...], kwargs: dict[str, Any]) -> str:
    parts = [event_name]
    for value in (*args, *kwargs.values()):
        if value is None or isinstance(value, bool):
            continue
        ident = _identity(value)
        if ident:
            parts.append(ident)
            break
    raw = "|".join(parts)
    digest = hashlib.sha256(raw.encode("utf-8", errors="replace")).hexdigest()[:24]
    return f"nd.{digest}"


def _identity(value: Any) -> str:
    if hasattr(value, "uuid") and getattr(value, "uuid", None) is not None:
        return f"subscription:{value.uuid}"
    if hasattr(value, "id") and getattr(value, "id", None) is not None:
        return f"id:{value.id}"
    if hasattr(value, "username") and getattr(value, "username", None):
        return f"user:{value.username}"
    if hasattr(value, "name") and getattr(value, "name", None):
        return f"name:{value.name}"
    if isinstance(value, (str, int)):
        return str(value)[:80]
    return ""


@dataclass(frozen=True)
class WebhookEnvelope:
    payload: dict[str, Any]
    send_at: float
    tries: int
    pending_webhooks: list[str] | None

    def for_destinations(self, destinations: set[str]) -> WebhookEnvelope:
        return replace(self, pending_webhooks=sorted(destinations))

    def retry_at(self, destinations: set[str], send_at: float) -> WebhookEnvelope:
        return replace(self.for_destinations(destinations), send_at=send_at, tries=self.tries + 1)


@dataclass(frozen=True)
class WebhookRetryPolicy:
    timeout: float
    attempts: int

    def can_retry(self, envelope: WebhookEnvelope, remaining: set[str]) -> bool:
        return bool(remaining) and envelope.tries + 1 < self.attempts


class ThresholdKind(StrEnum):
    usage = "usage"
    expiry = "expiry"


@dataclass(frozen=True)
class ThresholdCandidate:
    subscription_uuid: UUID
    observed: int | float
    expires_at: datetime | None


@dataclass(frozen=True)
class AdminUsageCandidate:
    admin_id: int
    used_traffic: int
    data_limit: int | None

    def has_limit(self) -> bool:
        return bool(self.data_limit and self.data_limit > 0)

    def usage_percentage(self) -> int:
        assert self.data_limit is not None
        return int((self.used_traffic * 100) / self.data_limit)


def backlog_limit(configured: int | None, default: int, occupied: int) -> int:
    """Preserve an explicit limit; otherwise leave room for the existing backlog."""
    return configured if configured is not None and configured > 0 else max(default, occupied)


def has_retry_headroom(occupied: int, capacity: int, *, pending: int = 0) -> bool:
    """Reserve half the journal for transient copies when checkpoints update."""
    return occupied + pending < capacity // 2


def queue_accepts_message(count: int, max_count: int, occupied: int, capacity: int, size: int) -> bool:
    """Admission never evicts an already accepted message or reservation."""
    return count < max_count and occupied + size <= capacity


@dataclass(frozen=True)
class NotificationFlag:
    category: str
    event: str
