"""Optional admin metrics shared by session and API-key principal projections."""

from dataclasses import dataclass

from sqlalchemy import func, select

from app.db import AsyncSession
from app.db.crud.admin import build_admin_details
from app.db.models import Admin, AdminUsageLogs, Subscription
from app.models.admin import AdminDetails


@dataclass(frozen=True, slots=True)
class PrincipalMetrics:
    subscription_count: int
    archived_usage_bytes: int


def metrics_columns(admin_id):
    subscription_count = select(func.count(Subscription.uuid)).where(Subscription.admin_id == admin_id)
    archived_usage = select(func.coalesce(func.sum(AdminUsageLogs.used_traffic_at_reset), 0)).where(
        AdminUsageLogs.admin_id == admin_id,
    )
    return subscription_count.correlate(Admin).scalar_subquery(), archived_usage.correlate(Admin).scalar_subquery()


async def read_principal_metrics(db: AsyncSession, admin_id: int) -> PrincipalMetrics:
    subscribers, usage = (await db.execute(select(*metrics_columns(admin_id)))).one()
    return PrincipalMetrics(int(subscribers), int(usage))


def project_principal(account: Admin, metrics: PrincipalMetrics | None = None) -> AdminDetails:
    if metrics is None:
        return build_admin_details(account)
    return build_admin_details(account, total_users=metrics.subscription_count, reseted_usage=metrics.archived_usage_bytes)
