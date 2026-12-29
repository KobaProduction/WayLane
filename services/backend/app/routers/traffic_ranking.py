"""Owner-only, bidirectional resource-consumption reporting; never a billing ledger."""

from datetime import UTC, datetime
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import get_db
from app.models.admin import AdminDetails
from app.traffic_ranking.adapters import SqlTrafficReader, peer_breakdown
from app.traffic_ranking.application import TrafficReport, report
from app.traffic_ranking.domain import (
    Filters,
    Group,
    Period,
    Ranking,
    Sort,
    Status,
    TrafficCounts,
    excluded_ids,
    report_window,
)

from .authentication import require_owner
from .report_timezone import report_timezone

router = APIRouter()


class RankingRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    start: datetime | None = None
    end: datetime | None = None
    all_time: bool = False
    group_by: Group = "subscription"
    period: Period = "day"
    timezone: str = Field("UTC", max_length=100)
    sort: Sort = "total_bytes"
    subscription_uuid: UUID | None = None
    node_uuid: UUID | None = None
    peer_id: str | None = Field(None, pattern="^[0-9a-f]{32}$")
    status: Status | None = None  # Current subscription status, never an inferred historical status.
    exclude_node_uuids: str | None = Field(None, max_length=7600)
    exclude_subscription_uuids: str | None = Field(None, max_length=7600)
    limit: int = Field(50, ge=1, le=100)
    offset: int = Field(0, ge=0, le=1_000_000)

    def plan(self, now: datetime) -> Ranking:
        if self.peer_id and not (self.node_uuid and self.subscription_uuid):
            raise ValueError("A peer requires both node_uuid and subscription_uuid")
        filters = Filters(
            report_window(self.start, self.end, self.all_time, now),
            self.node_uuid,
            self.subscription_uuid,
            self.status,
            excluded_ids(self.exclude_node_uuids),
            excluded_ids(self.exclude_subscription_uuids),
            self.peer_id,
        )
        return Ranking(filters, self.group_by, self.period, self.sort, self.limit, self.offset, report_timezone(self.timezone))


class ByteCounts(BaseModel):
    upload: str
    download: str
    total_bytes: str
    sample_count: int


class RankRow(ByteCounts):
    has_peers: bool
    id: str
    name: str
    status: Status | None


class ObservedPeriod(ByteCounts):
    period_start: datetime
    incomplete: bool


type RankingDimension = Group
type RankingInterval = Period


class TrafficRanking(BaseModel):
    source: Literal["node_subscription_usage_hours"]
    granularity: Literal["observation_utc_hour"]
    direction_available: Literal[True]
    billing_authoritative: Literal[False]
    group_by: RankingDimension
    period: RankingInterval
    start: datetime | None
    end: datetime | None
    coverage_start: datetime | None
    coverage_end: datetime | None
    total_groups: int
    sample_count: int
    total_upload: str
    total_download: str
    total_bytes: str
    limit: int
    offset: int
    has_more: bool
    rows: list[RankRow]
    buckets: list[ObservedPeriod]


def _wire_counts(counts: TrafficCounts) -> dict:
    return {"upload": str(counts.upload), "download": str(counts.download),
            "total_bytes": str(counts.total), "sample_count": counts.samples}


def _wire_report(result: TrafficReport) -> TrafficRanking:
    plan, summary = result.plan, result.summary
    window, counts = plan.filters.window, summary.counts
    return TrafficRanking(
        source="node_subscription_usage_hours", granularity="observation_utc_hour",
        direction_available=True, billing_authoritative=False,
        group_by=plan.group_by, period=plan.period, start=window.start if window else None,
        end=window.end if window else None, limit=plan.limit, offset=plan.offset,
        coverage_start=summary.first_observed, coverage_end=result.coverage_end,
        total_groups=summary.total_groups, total_upload=str(counts.upload), total_download=str(counts.download),
        total_bytes=str(counts.total), sample_count=counts.samples, has_more=result.has_more,
        rows=[RankRow(id=row.id, name=row.name, status=row.status, has_peers=row.has_peers, **_wire_counts(row.counts)) for row in result.rows],
        buckets=[ObservedPeriod(period_start=row.observation.start, incomplete=row.incomplete,
                                **_wire_counts(row.observation.counts)) for row in result.buckets],
    )


@router.get("/tunnel-usage")
async def tunnel_usage(
    node_uuid: UUID, subscription_uuid: UUID,
    start: datetime | None = None, end: datetime | None = None, all_time: bool = False,
    db: AsyncSession = Depends(get_db), _: AdminDetails = Depends(require_owner),
    offset: int = Query(0, ge=0, le=1_000_000), limit: int = Query(25, ge=1, le=100),
):
    """Directional traffic for managed peers on a single server and subscription."""
    try:
        window = report_window(start, end, all_time, datetime.now(UTC))
    except (ValueError, OverflowError) as exc:
        raise HTTPException(422, str(exc)) from exc
    return await peer_breakdown(db, node_uuid, subscription_uuid, window, offset, limit)


@router.get("/traffic-ranking", response_model=TrafficRanking)
async def traffic_ranking(
    query: Annotated[RankingRequest, Query()],
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_owner),
):
    """Report observed Xray and verified BlazeCore bytes at UTC-hour resolution. Omitted buckets have no observations."""
    now = datetime.now(UTC)
    try:
        plan = query.plan(now)
    except (ValueError, OverflowError) as exc:
        raise HTTPException(422, str(exc)) from exc
    return _wire_report(await report(SqlTrafficReader(db), plan, now))
