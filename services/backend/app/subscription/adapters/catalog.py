"""SQL for the already-authorized subscription catalog statement."""

from uuid import UUID

from sqlalchemy import Select, String, case, cast, func, select

from app.db import AsyncSession
from app.db.models import Group, Subscription
from app.subscription.domain.catalog import CatalogFilter, CatalogOrder


def _uuid_match(term: str):
    normalized = term.replace("-", "").lower()
    if len(normalized) == 32:
        return Subscription.uuid == UUID(hex=normalized)
    return func.replace(cast(Subscription.uuid, String), "-", "").startswith(normalized, autoescape=True)


def _filtered(statement: Select, filters: CatalogFilter) -> Select:
    if filters.owner_id is not None:
        statement = statement.where(Subscription.admin_id == filters.owner_id)
    if filters.uuid_search:
        statement = statement.where(_uuid_match(filters.uuid_search))
    if filters.status is not None:
        statement = statement.where(Subscription.status == filters.status)
    if filters.groups is not None:
        statement = statement.where(Subscription.groups.any(Group.id.in_(filters.groups)))
    return statement


def _ordered(statement: Select, sort: CatalogOrder) -> Select:
    expiry = Subscription.expire
    missing_last = case((expiry.is_(None), 1), else_=0).asc()
    columns = {
        CatalogOrder.newest: (Subscription.created_at.desc(),),
        CatalogOrder.oldest: (Subscription.created_at.asc(),),
        CatalogOrder.expiry_first: (missing_last, expiry.asc()),
        CatalogOrder.expiry_last: (missing_last, expiry.desc()),
        CatalogOrder.traffic_first: (Subscription.used_traffic.asc(),),
        CatalogOrder.traffic_last: (Subscription.used_traffic.desc(),),
        CatalogOrder.recent_activity: (Subscription.online_at.desc().nulls_last(),),
        CatalogOrder.oldest_activity: (Subscription.online_at.asc().nulls_last(),),
    }
    return statement.order_by(*columns[sort], Subscription.uuid)


async def read_catalog(
    db: AsyncSession, scoped: Select, filters: CatalogFilter, *, limit: int, offset: int,
) -> tuple[list[Subscription], int]:
    filtered = _filtered(scoped, filters)
    count = select(func.count()).select_from(filtered.subquery())
    total = (await db.execute(count)).scalar_one()
    rows = (await db.execute(_ordered(filtered, filters.order).limit(limit).offset(offset))).scalars().all()
    return list(rows), total
