"""Query policy for Xray's additive, hour-attributed traffic observations."""

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta, tzinfo
from typing import Literal
from uuid import UUID

Group = Literal["subscription", "node"]
Period = Literal["hour", "day"]
Sort = Literal["total_bytes", "upload", "download"]
Status = Literal["active", "disabled", "on_hold", "limited", "expired"]


@dataclass(frozen=True)
class Window:
    start: datetime
    end: datetime


@dataclass(frozen=True)
class Filters:
    window: Window | None
    node_uuid: UUID | None
    subscription_uuid: UUID | None
    status: Status | None
    excluded_nodes: tuple[UUID, ...]
    excluded_subscriptions: tuple[UUID, ...]
    peer_id: str | None = None


@dataclass(frozen=True)
class Ranking:
    filters: Filters
    group_by: Group
    period: Period
    sort: Sort
    limit: int
    offset: int
    zone: tzinfo = UTC


@dataclass(frozen=True, slots=True)
class TrafficCounts:
    upload: int
    download: int
    samples: int

    @property
    def total(self) -> int:
        return self.upload + self.download


@dataclass(frozen=True, slots=True)
class RankedEntity:
    id: str
    name: str
    status: Status | None
    counts: TrafficCounts
    has_peers: bool = False


@dataclass(frozen=True, slots=True)
class TrafficSummary:
    total_groups: int
    counts: TrafficCounts
    first_observed: datetime | None
    last_observed: datetime | None


@dataclass(frozen=True, slots=True)
class TrafficBucket:
    start: datetime
    counts: TrafficCounts


@dataclass(frozen=True, slots=True)
class TrafficSnapshot:
    rows: tuple[RankedEntity, ...]
    summary: TrafficSummary
    buckets: tuple[TrafficBucket, ...]


def hour_boundary(value: datetime) -> datetime:
    if value.utcoffset() is None:
        raise ValueError("A timezone offset is required on each boundary")
    value = value.astimezone(UTC)
    if value.minute or value.second or value.microsecond:
        raise ValueError("Boundaries must align with a whole UTC observation hour")
    return value


def report_window(start: datetime | None, end: datetime | None, all_time: bool, now: datetime) -> Window | None:
    if all_time:
        if start is not None or end is not None:
            raise ValueError("all_time cannot be combined with a start or end")
        return None
    next_hour = now.astimezone(UTC).replace(minute=0, second=0, microsecond=0) + timedelta(hours=1)
    stop = hour_boundary(end) if end is not None else next_hour
    begin = hour_boundary(start) if start is not None else stop - timedelta(days=30)
    if not begin < stop <= next_hour or stop - begin > timedelta(days=366):
        raise ValueError("Use a positive window of at most 366 days ending no later than the current hour's end")
    return Window(begin, stop)


def excluded_ids(csv: str | None) -> tuple[UUID, ...]:
    if not csv:
        return ()
    values = csv.split(",")
    if len(values) > 200:
        raise ValueError("At most 200 UUIDs may be excluded per dimension")
    return tuple(dict.fromkeys(UUID(item.strip()) for item in values))


def incomplete_period(period_start: datetime, period: Period, window: Window, now: datetime, zone: tzinfo = UTC) -> bool:
    if period == "hour":
        return period_start < window.start or period_start + timedelta(hours=1) > min(now, window.end)
    local = period_start.astimezone(zone)
    tomorrow = (local + timedelta(days=1)).replace(hour=0, minute=0, second=0, microsecond=0)
    # A report hour belongs to the local date of its start, including half-hour zones.
    first = period_start + timedelta(minutes=(-period_start.minute) % 60)
    return first < window.start or tomorrow.astimezone(UTC) > min(now, window.end)
