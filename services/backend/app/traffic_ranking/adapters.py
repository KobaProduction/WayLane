"""SQL read model for verified directional Xray and BlazeCore observations; the historic matrix and quota counters are unrelated."""

from datetime import UTC, datetime

from sqlalchemy import DateTime, cast, func, literal, null, select, union_all
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import (
    Subscription,
    SubscriptionHWID,
    blazecore_saved_configs as configs,
    node_agent_blazecore_peer_hours as peers,
    node_agent_registrations,
)
from app.db.report_calendar import local_day_bucket
from app.db.tunnel_identity import tunnel_device_id
from app.db.usage_hours import HOURS

from .domain import Filters, RankedEntity, Ranking, Sort, TrafficBucket, TrafficCounts, TrafficSnapshot, TrafficSummary

NODES = node_agent_registrations


def predicates(filters: Filters) -> list:
    clauses = []
    if filters.window:
        clauses.extend((HOURS.c.bucket_start >= filters.window.start, HOURS.c.bucket_start < filters.window.end))
    if filters.node_uuid is not None:
        clauses.append(HOURS.c.node_uuid == str(filters.node_uuid))
    if filters.subscription_uuid is not None:
        clauses.append(HOURS.c.subscription_uuid == filters.subscription_uuid)
    if filters.peer_id:
        clauses.append(HOURS.c.peer_id == filters.peer_id)
    if filters.status:
        clauses.append(Subscription.status == filters.status)
    if filters.excluded_nodes:
        clauses.append(HOURS.c.node_uuid.not_in([str(key) for key in filters.excluded_nodes]))
    if filters.excluded_subscriptions:
        clauses.append(HOURS.c.subscription_uuid.not_in(filters.excluded_subscriptions))
    return clauses


def select_facts(plan: Ranking):
    source = HOURS.outerjoin(Subscription, HOURS.c.subscription_uuid == Subscription.uuid)
    if plan.group_by == "node":
        source = source.outerjoin(NODES, HOURS.c.node_uuid == NODES.c.node_uuid)
    return select().select_from(source).where(*predicates(plan.filters))


def identity(plan: Ranking):
    if plan.group_by == "node":
        return HOURS.c.node_uuid, NODES.c.display_name, null(), (NODES.c.display_name,)
    return HOURS.c.subscription_uuid, func.nullif(func.trim(Subscription.note), ""), Subscription.status, (Subscription.note, Subscription.status)


def sums():
    return (
        func.sum(HOURS.c.uplink).label("upload"),
        func.sum(HOURS.c.downlink).label("download"),
        func.count().label("samples"),
    )


def groups(plan: Ranking):
    entity_id, name, status, extra_group = identity(plan)
    selected = select_facts(plan).with_only_columns(
        entity_id.label("entity_id"),
        name.label("name"),
        status.label("status"),
        *sums(),
        func.count(HOURS.c.peer_id).label("peer_samples"),
        func.min(HOURS.c.bucket_start).label("first_observed"),
        func.max(HOURS.c.bucket_start).label("last_observed"),
    )
    return selected.group_by(entity_id, *extra_group).cte("ranked_dimensions")


def summary(grouped):
    c = grouped.c
    return select(
        func.count().label("total_groups"),
        func.sum(c.upload).label("upload"),
        func.sum(c.download).label("download"),
        func.sum(c.samples).label("samples"),
        func.min(c.first_observed).label("first_observed"),
        func.max(c.last_observed).label("last_observed"),
    ).select_from(grouped)


def page(grouped, plan: Ranking):
    c = grouped.c
    rank = {"upload": c.upload, "download": c.download, "total_bytes": c.upload + c.download}[plan.sort]
    return select(grouped).order_by(rank.desc(), c.entity_id.asc()).offset(plan.offset).limit(plan.limit)


def bucket_expression(dialect: str, period: str):
    col = HOURS.c.bucket_start
    if dialect == "postgresql":
        return func.date_trunc(period, col, "UTC")
    if dialect in {"mysql", "mariadb"}:
        return func.date_format(col, "%Y-%m-%d %H:00:00" if period == "hour" else "%Y-%m-%d 00:00:00")
    return func.strftime("%Y-%m-%d %H:00:00" if period == "hour" else "%Y-%m-%d 00:00:00", col)


def series(plan: Ranking, dialect: str):
    window = plan.filters.window
    if plan.period == "day" and plan.zone is not UTC and window:
        bucket = local_day_bucket(dialect, HOURS.c.bucket_start, window.start, window.end, plan.zone)
    else:
        bucket = bucket_expression(dialect, plan.period)
    period = bucket.label("period_start")
    return select_facts(plan).with_only_columns(period, *sums()).group_by(period).order_by(period)


OUTPUT_FIELDS = (
    "entity_id",
    "name",
    "status",
    "upload",
    "download",
    "samples",
    "peer_samples",
    "first_observed",
    "last_observed",
    "total_groups",
    "period_start",
)


def tagged(query, section: str):
    source = query.subquery()
    # Typed source columns and SQL NULL share one record shape across page, summary, and period rows.
    # PostgreSQL resolves chained unions pairwise: two untyped NULLs would become text before the timestamp arm.
    missing = {"period_start": cast(null(), DateTime(timezone=True))}
    fields = [source.c.get(field, missing.get(field, null())).label(field) for field in OUTPUT_FIELDS]
    return select(literal(section).label("section"), *fields).select_from(source)


def snapshot(plan: Ranking, dialect: str):
    grouped = groups(plan)
    parts = [tagged(page(grouped, plan), "row"), tagged(summary(grouped), "summary")]
    if plan.filters.window is not None:
        parts.append(tagged(series(plan, dialect), "bucket"))
    return union_all(*parts)


def _ranked_key(row: RankedEntity, sort: Sort) -> tuple[int, str]:
    values = {"total_bytes": row.counts.total, "upload": row.counts.upload, "download": row.counts.download}
    return -values[sort], row.id


def _timestamp(value: datetime | str) -> datetime:
    parsed = datetime.fromisoformat(value) if isinstance(value, str) else value
    return parsed.astimezone(UTC) if parsed.tzinfo else parsed.replace(tzinfo=UTC)


def _counts(row) -> TrafficCounts:
    return TrafficCounts(int(row["upload"] or 0), int(row["download"] or 0), int(row["samples"] or 0))


def _ranked_entity(row) -> RankedEntity:
    key = str(row["entity_id"])
    return RankedEntity(key, row["name"] or key, row["status"], _counts(row), bool(row["peer_samples"]))


def _summary(row) -> TrafficSummary:
    first, last = row["first_observed"], row["last_observed"]
    return TrafficSummary(row["total_groups"], _counts(row), _timestamp(first) if first is not None else None,
                          _timestamp(last) if last is not None else None)


def _peer_rows(node, subject, window):
    c = peers.c
    bounds = (c.bucket_start >= window.start, c.bucket_start < window.end) if window else ()
    keys = c.peer_id, c.device_id, c.inbound_tag, c.config_id, configs.c.name
    up, down = func.sum(c.uplink), func.sum(c.downlink)
    return (
        select(*keys, up.label("upload"), down.label("download"))
        .select_from(peers.outerjoin(configs, configs.c.id == c.config_id))
        .where(c.node_uuid == str(node), c.subscription_uuid == subject, *bounds)
        .group_by(*keys).order_by((up + down).desc(), c.peer_id)
    )


async def peer_breakdown(db, node, subject, window, offset, limit):
    device = SubscriptionHWID
    rows = (await db.execute(_peer_rows(node, subject, window).offset(offset).limit(limit + 1))).all()
    labels = {}
    if rows:
        devices = await db.execute(select(device.id, device.created_at, device.device_model, device.device_os).where(
            device.subscription_uuid == subject))
        labels = {tunnel_device_id(subject, row.id, row.created_at).hex: row.device_model or row.device_os
                  for row in devices}
    return {"has_more": len(rows) > limit, "rows": [
        {"peer_id": row.peer_id, "device_id": row.device_id, "device": labels.get(row.device_id),
         "inbound": row.inbound_tag, "configuration": row.name, "config_id": row.config_id,
         "upload": str(row.upload), "download": str(row.download)}
        for row in rows[:limit]
    ]}


class SqlTrafficReader:
    def __init__(self, db: AsyncSession):
        self.db = db

    async def read(self, plan: Ranking) -> TrafficSnapshot:
        # One statement sees a single snapshot, even at PostgreSQL's default READ COMMITTED isolation.
        results = (await self.db.execute(snapshot(plan, self.db.get_bind().dialect.name))).mappings()
        sections = {"row": [], "bucket": [], "summary": []}
        for item in results:
            sections[item["section"]].append(item)
        # The SQL page is chosen before UNION ALL; union iteration order alone is not guaranteed.
        rows = sorted((_ranked_entity(row) for row in sections["row"]), key=lambda row: _ranked_key(row, plan.sort))
        buckets = [TrafficBucket(_timestamp(row["period_start"]), _counts(row)) for row in sections["bucket"]]
        buckets.sort(key=lambda bucket: bucket.start)
        return TrafficSnapshot(tuple(rows), _summary(sections["summary"][0]), tuple(buckets))
