"""Interpret a typed snapshot without SQL or wire-format details."""

from dataclasses import dataclass
from datetime import datetime, timedelta

from .domain import RankedEntity, Ranking, TrafficBucket, TrafficSummary, incomplete_period
from .ports import TrafficReader


@dataclass(frozen=True, slots=True)
class ReportBucket:
    observation: TrafficBucket
    incomplete: bool


@dataclass(frozen=True, slots=True)
class TrafficReport:
    plan: Ranking
    rows: tuple[RankedEntity, ...]
    summary: TrafficSummary
    buckets: tuple[ReportBucket, ...]

    @property
    def has_more(self) -> bool:
        return self.plan.offset + len(self.rows) < self.summary.total_groups

    @property
    def coverage_end(self) -> datetime | None:
        last = self.summary.last_observed
        return last + timedelta(hours=1) if last is not None else None


async def report(reader: TrafficReader, plan: Ranking, now: datetime) -> TrafficReport:
    snapshot = await reader.read(plan)
    window = plan.filters.window
    buckets = () if window is None else tuple(
        ReportBucket(bucket, incomplete_period(bucket.start, plan.period, window, now, plan.zone)) for bucket in snapshot.buckets
    )
    return TrafficReport(plan, snapshot.rows, snapshot.summary, buckets)
