"""Operator catalog filters, independent of HTTP and storage."""

from dataclasses import dataclass
from enum import StrEnum


class CatalogOrder(StrEnum):
    newest = "-created_at"
    oldest = "created_at"
    expiry_first = "expire_at"
    expiry_last = "-expire_at"
    traffic_first = "used_traffic"
    traffic_last = "-used_traffic"
    recent_activity = "-last_traffic_at"
    oldest_activity = "last_traffic_at"


@dataclass(frozen=True)
class CatalogFilter:
    uuid_search: str
    groups: tuple[int, ...] | None
    status: str | None
    order: CatalogOrder
    owner_id: int | None = None
