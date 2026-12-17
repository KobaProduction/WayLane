from .domain import (
    CATALOG_NODE_LIMIT,
    CATALOG_SUBSCRIPTION_LIMIT,
    DEVICE_GROUP_LIMIT,
    HISTORY_LIMIT,
    MATRIX_LIMIT,
    RECENT_DEVICE_LIMIT,
    SERIES_LIMIT,
    HistoryPlan,
    MatrixPlan,
    ReportWindow,
    SeriesPlan,
)
from .ports import AnalyticsCatalogReader, AnalyticsReportsReader


async def read_usage_matrix(reader: AnalyticsReportsReader, plan: MatrixPlan) -> dict[str, object]:
    rows = await reader.usage_matrix(plan, MATRIX_LIMIT + 1)
    return {
        "rows": rows[:MATRIX_LIMIT],
        "truncated": len(rows) > MATRIX_LIMIT,
        "all_time": plan.filters.window is None,
        "direction_available": False,
        "note": "Subscription/node history contains only total bytes; no per-subscription upload/download breakdown.",
    }


async def read_node_history(reader: AnalyticsReportsReader, plan: HistoryPlan) -> dict[str, object]:
    rows = await reader.node_history(plan, HISTORY_LIMIT + 1)
    return {
        "rows": rows[:HISTORY_LIMIT],
        "truncated": len(rows) > HISTORY_LIMIT,
        "direction_available": plan.direction_available,
        "source": plan.source,
    }


async def read_device_summary(reader: AnalyticsReportsReader, window: ReportWindow) -> dict[str, object]:
    observations = await reader.devices(window, DEVICE_GROUP_LIMIT, RECENT_DEVICE_LIMIT)
    return {
        **observations,
        "note": "HWID is a current snapshot; User-Agent counts are subscription refreshes, not VPN sessions.",
    }


async def read_usage_series(reader: AnalyticsReportsReader, plan: SeriesPlan) -> dict[str, object]:
    ranked = await reader.rank_series(plan, SERIES_LIMIT)
    if not ranked:
        return {"series": [], "rows": [], "truncated": False, "direction_available": False}
    rows = await reader.usage_series(plan, ranked, HISTORY_LIMIT + 1)
    by_subscription = plan.dimension == "subscription"
    return {
        "series": [
            {
                "id": str(series.id) if by_subscription else series.id,
                "name": str(series.name) if by_subscription else series.name,
                "total_bytes": series.total_bytes,
            }
            for series in ranked
        ],
        "rows": rows[:HISTORY_LIMIT],
        "truncated": len(rows) > HISTORY_LIMIT,
        "direction_available": False,
    }


async def read_catalog(reader: AnalyticsCatalogReader) -> dict[str, object]:
    subscriptions = await reader.catalog_subscriptions(CATALOG_SUBSCRIPTION_LIMIT)
    nodes = await reader.catalog_nodes(CATALOG_NODE_LIMIT)
    return {
        "subscriptions": subscriptions,
        "nodes": nodes,
        "catalog_truncated": (
            len(subscriptions) == CATALOG_SUBSCRIPTION_LIMIT or len(nodes) == CATALOG_NODE_LIMIT
        ),
    }
