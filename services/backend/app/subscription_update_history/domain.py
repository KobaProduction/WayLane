"""Subscription-update records and the storage length contract."""

from dataclasses import dataclass
from datetime import datetime
from uuid import UUID


@dataclass(frozen=True)
class FieldBounds:
    user_agent: int
    ip: int
    hwid: int


@dataclass(frozen=True)
class SubscriptionUpdateRecord:
    subscription_uuid: UUID
    user_agent: str
    ip: str | None
    hwid: str | None
    created_at: datetime


def bounded_update(
    subscription_uuid: UUID, user_agent: str, ip: str | None, hwid: str | None, now: datetime, bounds: FieldBounds
) -> SubscriptionUpdateRecord:
    return SubscriptionUpdateRecord(
        subscription_uuid, (user_agent or "")[:bounds.user_agent], (ip or "")[:bounds.ip] or None,
        (hwid or "")[:bounds.hwid] or None, now,
    )
