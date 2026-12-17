from datetime import UTC, datetime, timedelta, timezone
from uuid import uuid4

import pytest

from app.business_analytics.application import read_catalog, read_usage_matrix, read_usage_series
from app.business_analytics.domain import (
    CATALOG_NODE_LIMIT,
    CATALOG_SUBSCRIPTION_LIMIT,
    HISTORY_LIMIT,
    MATRIX_LIMIT,
    SERIES_LIMIT,
    RankedSeries,
    SeriesPlan,
    history_plan,
    matrix_plan,
    report_window,
    traffic_filters,
)

_NOW = datetime(2026, 12, 17, tzinfo=UTC)


def test_report_window_normalizes_utc_and_keeps_inclusive_request_bounds():
    def clock():
        return _NOW

    default = report_window(None, None, clock)
    assert (default.start, default.end) == (_NOW - timedelta(days=30), _NOW)

    end = (_NOW + timedelta(days=1)).astimezone(timezone(timedelta(hours=3)))
    exact = report_window(end - timedelta(days=366), end, clock)
    assert exact.end == _NOW + timedelta(days=1)
    assert exact.end.tzinfo is UTC
    window = report_window(None, None, clock)
    assert history_plan(window, "day", None, None, None).direction_available is True
    assert history_plan(window, "day", None, None, str(uuid4())).direction_available is False


class SeriesReader:
    def __init__(self, ranked):
        self.ranked = ranked
        self.calls = []

    async def rank_series(self, plan, limit):
        self.calls.append(("rank", plan, limit))
        return self.ranked

    async def usage_series(self, plan, selected, limit):
        self.calls.append(("series", plan, selected, limit))
        return [{"total_bytes": 1}] * limit

    async def usage_matrix(self, plan, limit):
        self.calls.append(("matrix", plan, limit))
        return [{"total_bytes": 2}] * limit


@pytest.mark.asyncio
async def test_series_uses_ranked_ids_only_and_never_fetches_an_empty_rank():
    def clock():
        return _NOW

    filters = traffic_filters(report_window(None, None, clock), 15, None, None, None)
    plan = SeriesPlan(filters, "hour", "subscription")
    subject = uuid4()
    ranked = [RankedSeries(subject, subject, 42)]
    reader = SeriesReader(ranked)
    result = await read_usage_series(reader, plan)
    assert reader.calls == [("rank", plan, SERIES_LIMIT), ("series", plan, ranked, HISTORY_LIMIT + 1)]
    assert result["series"] == [{"id": str(subject), "name": str(subject), "total_bytes": 42}]
    assert len(result["rows"]) == HISTORY_LIMIT and result["truncated"]

    empty = SeriesReader([])
    assert await read_usage_series(empty, plan) == {
        "series": [], "rows": [], "truncated": False, "direction_available": False,
    }
    assert empty.calls == [("rank", plan, SERIES_LIMIT)]


@pytest.mark.asyncio
async def test_matrix_requests_one_sentinel_and_preserves_no_direction_claim():
    plan = matrix_plan(traffic_filters(None, None, None, None, None), "active")
    reader = SeriesReader([])
    matrix = await read_usage_matrix(reader, plan)
    assert reader.calls == [("matrix", plan, MATRIX_LIMIT + 1)]
    assert len(matrix["rows"]) == MATRIX_LIMIT
    assert matrix["truncated"] and matrix["all_time"] and not matrix["direction_available"]


@pytest.mark.asyncio
async def test_catalog_caps_each_projection_independently():
    class Reader:
        async def catalog_subscriptions(self, limit):
            assert limit == CATALOG_SUBSCRIPTION_LIMIT
            return [{"uuid": "one"}]

        async def catalog_nodes(self, limit):
            assert limit == CATALOG_NODE_LIMIT
            return [{"id": 1}] * limit

    response = await read_catalog(Reader())
    assert response["subscriptions"] == [{"uuid": "one"}]
    assert len(response["nodes"]) == CATALOG_NODE_LIMIT
    assert response["catalog_truncated"] is True
