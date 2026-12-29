"""Stable opaque label for one registration, even when SQLite reuses an integer ID."""

from datetime import UTC, datetime
from uuid import UUID, uuid5


def tunnel_device_id(subscription: UUID, device_id: int, created_at: datetime) -> UUID:
    registered = created_at.astimezone(UTC) if created_at.tzinfo else created_at.replace(tzinfo=UTC)
    return uuid5(subscription, f"{device_id}:{registered.isoformat(timespec='microseconds')}")
