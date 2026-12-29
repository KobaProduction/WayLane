"""Read-only VPN business analytics from WayLane database tables.

No schema migrations, new collectors, persistence preferences, or scheduler.
NodeSubscriptionUsage stores aggregate subscription traffic only; NodeUsage stores direction
totals. Never infer per-subscription upload/download from those unrelated aggregates.
"""

from contextlib import contextmanager
from datetime import UTC, datetime
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.business_analytics.adapters import SqlAnalyticsReports
from app.business_analytics.application import (
    read_catalog,
    read_device_summary,
    read_node_history,
    read_usage_matrix,
    read_usage_series,
)
from app.business_analytics.domain import (
    InvalidReport,
    SeriesPlan,
    history_plan,
    matrix_plan,
    report_window,
    series_dimension,
    traffic_filters,
)
from app.db import get_db
from app.models.admin import AdminDetails

from .authentication import require_owner
from .report_timezone import report_timezone
from .traffic_ranking import router as traffic_ranking_router

router = APIRouter(prefix="/api/business-analytics", tags=["Business Analytics"])
router.include_router(traffic_ranking_router)


def _utc_now() -> datetime:
    return datetime.now(UTC)


@contextmanager
def _report_request():
    try:
        yield
    except InvalidReport as exc:
        raise HTTPException(422, str(exc)) from exc


@router.get("/catalog")
async def catalog(
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_owner),
):
    """Read-only subscription/node discovery without exposing technical account IDs."""
    return await read_catalog(SqlAnalyticsReports(db))


@router.get("/matrix")
async def subscription_node_matrix(
    start: datetime | None = None,
    end: datetime | None = None,
    all_time: bool = False,
    node_id: int | None = Query(None, gt=0),
    subscription_uuid: UUID | None = None,
    status: str | None = None,
    exclude_node_ids: str | None = None,
    exclude_subscription_uuids: str | None = None,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_owner),
):
    """One SQL aggregation showing both subscription→nodes and node→subscriptions.

    Subscription-level historical upload/download is not collected. Values are the
    sum of stored 10-minute subscription/node traffic samples, not cumulative quotas.
    """
    with _report_request():
        window = None if all_time else report_window(start, end, _utc_now)
        filters = traffic_filters(window, node_id, subscription_uuid, exclude_node_ids, exclude_subscription_uuids)
        return await read_usage_matrix(SqlAnalyticsReports(db), matrix_plan(filters, status))


@router.get("/nodes")
async def node_history(
    start: datetime | None = None,
    end: datetime | None = None,
    period: Literal["hour", "day"] = "day",
    timezone: str = "UTC",
    node_ids: str | None = None,
    exclude_node_ids: str | None = None,
    exclude_subscription_uuids: str | None = None,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_owner),
):
    """Historical node traffic by direction, or bridge-adjusted total only."""
    with _report_request():
        window = report_window(start, end, _utc_now)
        plan = history_plan(window, period, node_ids, exclude_node_ids, exclude_subscription_uuids)
        return await read_node_history(SqlAnalyticsReports(db, report_timezone(timezone)), plan)


@router.get("/devices")
async def device_summary(
    start: datetime | None = None,
    end: datetime | None = None,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_owner),
):
    """Current HWID breakdown + observed subscription user-agents for period.

    Last-used data is not a complete history of changes or actual VPN session
    traffic; never equate subscription updates to connected VPN clients.
    """
    with _report_request():
        window = report_window(start, end, _utc_now)
        return await read_device_summary(SqlAnalyticsReports(db), window)


@router.get("/traffic-series")
async def subscription_node_traffic_series(
    start: datetime | None = None,
    end: datetime | None = None,
    period: Literal["hour", "day"] = "day",
    timezone: str = "UTC",
    subscription_uuid: UUID | None = None,
    node_id: int | None = Query(None, gt=0),
    exclude_node_ids: str | None = None,
    exclude_subscription_uuids: str | None = None,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_owner),
):
    """Top 12 per-subscription/per-node traffic time series for one selected party."""
    with _report_request():
        dimension = series_dimension(node_id, subscription_uuid)
        window = report_window(start, end, _utc_now)
        filters = traffic_filters(window, node_id, subscription_uuid, exclude_node_ids, exclude_subscription_uuids)
        return await read_usage_series(SqlAnalyticsReports(db, report_timezone(timezone)), SeriesPlan(filters, period, dimension))
