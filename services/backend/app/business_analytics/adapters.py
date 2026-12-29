"""SQL projections for usage reports; scope and multi-query planning live inward."""

from datetime import UTC, tzinfo
from typing import TYPE_CHECKING

from sqlalchemy import func, select

from app.db.models import Node, NodeSubscriptionUsage, NodeUsage, Subscription, SubscriptionHWID, SubscriptionUpdate
from app.db.report_calendar import local_day_bucket

from .domain import RankedSeries

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession

    from .domain import HistoryPlan, MatrixPlan, ReportWindow, SeriesPlan, TrafficFilters


def _bucket(db: AsyncSession, value, period: str, window: ReportWindow, zone: tzinfo):
    dialect = db.bind.dialect.name
    if period == "day" and zone is not UTC:
        return local_day_bucket(dialect, value, window.start, window.end, zone)
    if dialect in ("mysql", "mariadb"):
        return func.date_format(value, "%Y-%m-%d %H:00:00" if period == "hour" else "%Y-%m-%d")
    return func.date_trunc(period, value)


def _traffic_terms(filters: TrafficFilters):
    terms = []
    if filters.window is not None:
        terms.extend((
            NodeSubscriptionUsage.created_at >= filters.window.start,
            NodeSubscriptionUsage.created_at < filters.window.end,
        ))
    if filters.subscription_uuid is not None:
        terms.append(Subscription.uuid == filters.subscription_uuid)
    if filters.node_id is not None:
        terms.append(Node.id == filters.node_id)
    if filters.excluded_nodes:
        terms.append(~Node.id.in_(filters.excluded_nodes))
    if filters.excluded_subscriptions:
        terms.append(~Subscription.uuid.in_(filters.excluded_subscriptions))
    return terms


def _catalog_subscription(row) -> dict[str, object]:
    return {
        "uuid": str(row.uuid),
        "status": row.status.value,
        "online_at": row.online_at.isoformat() if row.online_at else None,
    }


def _catalog_node(row) -> dict[str, object]:
    return {"id": row.id, "name": row.name, "status": row.status.value, "core_id": row.core_config_id}


def _subscription_traffic(select_query):
    return (
        select_query.select_from(NodeSubscriptionUsage)
        .join(Subscription, Subscription.uuid == NodeSubscriptionUsage.subscription_uuid)
        .join(Node, Node.id == NodeSubscriptionUsage.node_id)
    )


def _matrix_query(plan: MatrixPlan, limit: int):
    terms = _traffic_terms(plan.filters)
    if plan.status:
        terms.append(Subscription.status == plan.status)
    fields = select(
        Subscription.uuid.label("subscription_uuid"),
        Subscription.status,
        Node.id.label("node_id"),
        Node.name.label("node_name"),
        func.sum(NodeSubscriptionUsage.used_traffic).label("total_bytes"),
        func.max(NodeSubscriptionUsage.created_at).label("last_recorded_at"),
    )
    return (
        _subscription_traffic(fields).where(*terms)
        .group_by(Subscription.uuid, Subscription.status, Node.id, Node.name)
        .order_by(func.sum(NodeSubscriptionUsage.used_traffic).desc(), Subscription.uuid, Node.id)
        .limit(limit)
    )


def _matrix_row(row) -> dict[str, object]:
    return {
        "subscription_uuid": str(row.subscription_uuid),
        "status": row.status.value,
        "node_id": row.node_id,
        "node_name": row.node_name,
        "total_bytes": int(row.total_bytes or 0),
        "last_recorded_at": row.last_recorded_at.isoformat() if row.last_recorded_at else None,
    }


def _node_history_terms(plan: HistoryPlan, table):
    terms = [table.created_at >= plan.window.start, table.created_at < plan.window.end]
    if plan.selected_nodes:
        terms.append(Node.id.in_(plan.selected_nodes))
    if plan.excluded_nodes:
        terms.append(~Node.id.in_(plan.excluded_nodes))
    return terms


def _node_history_query(plan: HistoryPlan, bucket):
    return (
        select(
            bucket.label("period_start"),
            Node.id.label("node_id"),
            Node.name.label("node_name"),
            func.sum(NodeUsage.uplink).label("upload"),
            func.sum(NodeUsage.downlink).label("download"),
        )
        .select_from(NodeUsage)
        .join(Node, Node.id == NodeUsage.node_id)
        .where(*_node_history_terms(plan, NodeUsage))
        .group_by(bucket, Node.id, Node.name)
    )


def _adjusted_history_query(plan: HistoryPlan, bucket):
    fields = select(
        bucket.label("period_start"),
        Node.id.label("node_id"),
        Node.name.label("node_name"),
        func.sum(NodeSubscriptionUsage.used_traffic).label("total_bytes"),
    )
    return (
        _subscription_traffic(fields)
        .where(
            *_node_history_terms(plan, NodeSubscriptionUsage),
            ~Subscription.uuid.in_(plan.excluded_subscriptions),
        )
        .group_by(bucket, Node.id, Node.name)
    )


def _history_row(row, directional: bool) -> dict[str, object]:
    upload = int(row.upload or 0) if directional else None
    download = int(row.download or 0) if directional else None
    total = int((row.upload or 0) + (row.download or 0)) if directional else int(row.total_bytes or 0)
    return {
        "period_start": str(row.period_start),
        "node_id": row.node_id,
        "node_name": row.node_name,
        "total_bytes": total,
        "upload": upload,
        "download": download,
    }


def _device_count_query(field, limit: int, window: ReportWindow | None = None):
    table = SubscriptionHWID if window is None else SubscriptionUpdate
    query = select(field, func.count()).select_from(table)
    if window is not None:
        query = query.where(SubscriptionUpdate.created_at >= window.start, SubscriptionUpdate.created_at < window.end)
    return query.group_by(field).order_by(func.count().desc()).limit(limit)


def _recent_devices_query(limit: int):
    return (
        select(
            Subscription.uuid,
            SubscriptionHWID.device_os,
            SubscriptionHWID.os_version,
            SubscriptionHWID.device_model,
            SubscriptionHWID.last_used_at,
        )
        .select_from(SubscriptionHWID)
        .join(Subscription, Subscription.uuid == SubscriptionHWID.subscription_uuid)
        .order_by(SubscriptionHWID.last_used_at.desc())
        .limit(limit)
    )


def _recent_device(row) -> dict[str, object]:
    return {
        "subscription_uuid": str(row.uuid),
        "system": row.device_os,
        "version": row.os_version,
        "model": row.device_model,
        "last_used_at": row.last_used_at.isoformat() if row.last_used_at else None,
    }


def _series_columns(plan: SeriesPlan):
    return (Subscription.uuid, Subscription.uuid) if plan.dimension == "subscription" else (Node.id, Node.name)


def _rank_series_query(plan: SeriesPlan, limit: int):
    series_id, series_name = _series_columns(plan)
    fields = select(
        series_id.label("series_id"),
        series_name.label("series_name"),
        func.sum(NodeSubscriptionUsage.used_traffic).label("total_bytes"),
    )
    return (
        _subscription_traffic(fields)
        .where(*_traffic_terms(plan.filters))
        .group_by(series_id, series_name)
        .order_by(func.sum(NodeSubscriptionUsage.used_traffic).desc())
        .limit(limit)
    )


def _usage_series_query(plan: SeriesPlan, selected: list[RankedSeries], limit: int, bucket):
    series_id, _ = _series_columns(plan)
    fields = select(
        bucket.label("period_start"),
        series_id.label("series_id"),
        func.sum(NodeSubscriptionUsage.used_traffic).label("total_bytes"),
    )
    return (
        _subscription_traffic(fields)
        .where(*_traffic_terms(plan.filters), series_id.in_([series.id for series in selected]))
        .group_by(bucket, series_id)
        .order_by(bucket, series_id)
        .limit(limit)
    )


def _series_row(row, by_subscription: bool) -> dict[str, object]:
    return {
        "period_start": str(row.period_start),
        "series_id": str(row.series_id) if by_subscription else row.series_id,
        "total_bytes": int(row.total_bytes or 0),
    }


class SqlAnalyticsReports:
    def __init__(self, db: AsyncSession, zone: tzinfo = UTC) -> None:
        self.db = db
        self.zone = zone

    async def catalog_subscriptions(self, limit: int) -> list[dict[str, object]]:
        query = select(Subscription.uuid, Subscription.status, Subscription.online_at).order_by(Subscription.uuid)
        rows = (await self.db.execute(query.limit(limit))).all()
        return [_catalog_subscription(row) for row in rows]

    async def catalog_nodes(self, limit: int) -> list[dict[str, object]]:
        query = select(Node.id, Node.name, Node.status, Node.core_config_id).order_by(Node.name)
        rows = (await self.db.execute(query.limit(limit))).all()
        return [_catalog_node(row) for row in rows]

    async def usage_matrix(self, plan: MatrixPlan, limit: int) -> list[dict[str, object]]:
        rows = (await self.db.execute(_matrix_query(plan, limit))).all()
        return [_matrix_row(row) for row in rows]

    async def node_history(self, plan: HistoryPlan, limit: int) -> list[dict[str, object]]:
        direction = plan.direction_available
        table = NodeUsage if direction else NodeSubscriptionUsage
        bucket = _bucket(self.db, table.created_at, plan.period, plan.window, self.zone)
        query = _node_history_query(plan, bucket) if direction else _adjusted_history_query(plan, bucket)
        rows = (await self.db.execute(query.order_by(bucket, Node.id).limit(limit))).all()
        return [_history_row(row, direction) for row in rows]

    async def devices(
        self, window: ReportWindow, group_limit: int, recent_limit: int
    ) -> dict[str, list[dict[str, object]]]:
        systems = await self._device_counts(SubscriptionHWID.device_os, group_limit)
        versions = await self._device_counts(SubscriptionHWID.os_version, group_limit)
        models = await self._device_counts(SubscriptionHWID.device_model, group_limit)
        clients = await self._device_counts(SubscriptionUpdate.user_agent, group_limit, window=window)
        latest = (await self.db.execute(_recent_devices_query(recent_limit))).all()
        return {
            "systems": systems,
            "versions": versions,
            "models": models,
            "user_agents": clients,
            "recent": [_recent_device(row) for row in latest],
        }

    async def _device_counts(
        self, field, limit: int, *, window: ReportWindow | None = None
    ) -> list[dict[str, object]]:
        rows = (await self.db.execute(_device_count_query(field, limit, window))).all()
        return [{"name": name or "Неизвестно", "count": int(count)} for name, count in rows]

    async def rank_series(self, plan: SeriesPlan, limit: int) -> list[RankedSeries]:
        rows = (await self.db.execute(_rank_series_query(plan, limit))).all()
        return [RankedSeries(row.series_id, row.series_name, int(row.total_bytes or 0)) for row in rows]

    async def usage_series(
        self, plan: SeriesPlan, selected: list[RankedSeries], limit: int
    ) -> list[dict[str, object]]:
        bucket = _bucket(self.db, NodeSubscriptionUsage.created_at, plan.period, plan.filters.window, self.zone)
        rows = (await self.db.execute(_usage_series_query(plan, selected, limit, bucket))).all()
        return [_series_row(row, plan.dimension == "subscription") for row in rows]
