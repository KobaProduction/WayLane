"""SQL projections for usage reports; scope and multi-query planning live inward."""

from typing import TYPE_CHECKING

from sqlalchemy import func, select

from app.db.models import Node, NodeSubscriptionUsage, NodeUsage, Subscription, SubscriptionHWID, SubscriptionUpdate

from .domain import RankedSeries

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession

    from .domain import HistoryPlan, MatrixPlan, ReportWindow, SeriesPlan, TrafficFilters


def _bucket(db: AsyncSession, value, period: str):
    dialect = db.bind.dialect.name
    if dialect == "sqlite":
        return func.strftime("%Y-%m-%dT%H:00:00", value) if period == "hour" else func.date(value)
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


class SqlAnalyticsReports:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def usage_matrix(self, plan: MatrixPlan, limit: int) -> list[dict[str, object]]:
        db = self.db
        terms = _traffic_terms(plan.filters)
        if plan.status:
            terms.append(Subscription.status == plan.status)
        query = (
            select(
                Subscription.uuid.label("subscription_uuid"),
                Subscription.status,
                Node.id.label("node_id"),
                Node.name.label("node_name"),
                func.sum(NodeSubscriptionUsage.used_traffic).label("total_bytes"),
                func.max(NodeSubscriptionUsage.created_at).label("last_recorded_at"),
            )
            .select_from(NodeSubscriptionUsage)
            .join(Subscription, Subscription.uuid == NodeSubscriptionUsage.subscription_uuid)
            .join(Node, Node.id == NodeSubscriptionUsage.node_id)
            .where(*terms)
            .group_by(Subscription.uuid, Subscription.status, Node.id, Node.name)
            .order_by(func.sum(NodeSubscriptionUsage.used_traffic).desc(), Subscription.uuid, Node.id)
            .limit(limit)
        )
        rows = (await db.execute(query)).all()
        return [
            {
                "subscription_uuid": str(row.subscription_uuid),
                "status": row.status.value,
                "node_id": row.node_id,
                "node_name": row.node_name,
                "total_bytes": int(row.total_bytes or 0),
                "last_recorded_at": row.last_recorded_at.isoformat() if row.last_recorded_at else None,
            }
            for row in rows
        ]

    async def node_history(self, plan: HistoryPlan, limit: int) -> list[dict[str, object]]:
        db = self.db
        begin, finish = plan.window.start, plan.window.end
        selected = plan.selected_nodes
        excluded_nodes = plan.excluded_nodes
        excluded_subscriptions = plan.excluded_subscriptions
        subscription_adjusted = not plan.direction_available
        period = plan.period
        table = NodeSubscriptionUsage if subscription_adjusted else NodeUsage
        bucket = _bucket(db, table.created_at, period)
        terms = [table.created_at >= begin, table.created_at < finish]
        if selected:
            terms.append(Node.id.in_(selected))
        if excluded_nodes:
            terms.append(~Node.id.in_(excluded_nodes))
        if subscription_adjusted:
            terms.append(~Subscription.uuid.in_(excluded_subscriptions))
            query = (
                select(
                    bucket.label("period_start"),
                    Node.id.label("node_id"),
                    Node.name.label("node_name"),
                    func.sum(NodeSubscriptionUsage.used_traffic).label("total_bytes"),
                )
                .select_from(NodeSubscriptionUsage)
                .join(Node, Node.id == NodeSubscriptionUsage.node_id)
                .join(Subscription, Subscription.uuid == NodeSubscriptionUsage.subscription_uuid)
                .where(*terms)
                .group_by(bucket, Node.id, Node.name)
            )
        else:
            query = (
                select(
                    bucket.label("period_start"),
                    Node.id.label("node_id"),
                    Node.name.label("node_name"),
                    func.sum(NodeUsage.uplink).label("upload"),
                    func.sum(NodeUsage.downlink).label("download"),
                )
                .select_from(NodeUsage)
                .join(Node, Node.id == NodeUsage.node_id)
                .where(*terms)
                .group_by(bucket, Node.id, Node.name)
            )
        rows = (await db.execute(query.order_by(bucket, Node.id).limit(limit))).all()
        return [
            {
                "period_start": str(row.period_start),
                "node_id": row.node_id,
                "node_name": row.node_name,
                "total_bytes": int(row.total_bytes or 0)
                if subscription_adjusted
                else int((row.upload or 0) + (row.download or 0)),
                "upload": None if subscription_adjusted else int(row.upload or 0),
                "download": None if subscription_adjusted else int(row.download or 0),
            }
            for row in rows
        ]

    async def devices(
        self, window: ReportWindow, group_limit: int, recent_limit: int
    ) -> dict[str, list[dict[str, object]]]:
        db = self.db
        begin, finish = window.start, window.end

        def group_by(field, *, date_limit=False):
            q = select(field, func.count()).select_from(SubscriptionHWID if not date_limit else SubscriptionUpdate)
            if date_limit:
                q = q.where(SubscriptionUpdate.created_at >= begin, SubscriptionUpdate.created_at < finish)
            return q.group_by(field).order_by(func.count().desc()).limit(group_limit)

        systems = (await db.execute(group_by(SubscriptionHWID.device_os))).all()
        versions = (await db.execute(group_by(SubscriptionHWID.os_version))).all()
        models = (await db.execute(group_by(SubscriptionHWID.device_model))).all()
        clients = (await db.execute(group_by(SubscriptionUpdate.user_agent, date_limit=True))).all()
        latest = (
            await db.execute(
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
                .limit(recent_limit)
            )
        ).all()

        def as_items(rows):
            return [{"name": name or "Неизвестно", "count": int(count)} for name, count in rows]

        return {
            "systems": as_items(systems),
            "versions": as_items(versions),
            "models": as_items(models),
            "user_agents": as_items(clients),
            "recent": [
                {
                    "subscription_uuid": str(r.uuid),
                    "system": r.device_os,
                    "version": r.os_version,
                    "model": r.device_model,
                    "last_used_at": r.last_used_at.isoformat() if r.last_used_at else None,
                }
                for r in latest
            ],
        }

    async def rank_series(self, plan: SeriesPlan, limit: int) -> list[RankedSeries]:
        db = self.db
        terms = _traffic_terms(plan.filters)
        by_subscription = plan.dimension == "subscription"
        dimension_id = Subscription.uuid if by_subscription else Node.id
        dimension_name = Subscription.uuid if by_subscription else Node.name
        base = (
            select(
                dimension_id.label("series_id"),
                dimension_name.label("series_name"),
                func.sum(NodeSubscriptionUsage.used_traffic).label("total_bytes"),
            )
            .select_from(NodeSubscriptionUsage)
            .join(Subscription, Subscription.uuid == NodeSubscriptionUsage.subscription_uuid)
            .join(Node, Node.id == NodeSubscriptionUsage.node_id)
            .where(*terms)
            .group_by(dimension_id, dimension_name)
            .order_by(func.sum(NodeSubscriptionUsage.used_traffic).desc())
            .limit(limit)
        )
        rows = (await db.execute(base)).all()
        return [RankedSeries(row.series_id, row.series_name, int(row.total_bytes or 0)) for row in rows]

    async def usage_series(
        self, plan: SeriesPlan, selected: list[RankedSeries], limit: int
    ) -> list[dict[str, object]]:
        db = self.db
        terms = _traffic_terms(plan.filters)
        by_subscription = plan.dimension == "subscription"
        dimension_id = Subscription.uuid if by_subscription else Node.id
        bucket = _bucket(db, NodeSubscriptionUsage.created_at, plan.period)
        rows = (
            await db.execute(
                select(
                    bucket.label("period_start"),
                    dimension_id.label("series_id"),
                    func.sum(NodeSubscriptionUsage.used_traffic).label("total_bytes"),
                )
                .select_from(NodeSubscriptionUsage)
                .join(Subscription, Subscription.uuid == NodeSubscriptionUsage.subscription_uuid)
                .join(Node, Node.id == NodeSubscriptionUsage.node_id)
                .where(*terms, dimension_id.in_([s.id for s in selected]))
                .group_by(bucket, dimension_id)
                .order_by(bucket, dimension_id)
                .limit(limit)
            )
        ).all()
        return [
            {
                "period_start": str(r.period_start),
                "series_id": str(r.series_id) if by_subscription else r.series_id,
                "total_bytes": int(r.total_bytes or 0),
            }
            for r in rows
        ]
