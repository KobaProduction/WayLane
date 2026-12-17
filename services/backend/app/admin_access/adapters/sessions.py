"""Translate signed administrator sessions into the existing API principal view."""
from collections.abc import Callable

from sqlalchemy import func, select
from sqlalchemy.orm import selectinload

from app.db import AsyncSession
from app.db.crud.admin import build_admin_details, get_admin, get_admin_by_id
from app.db.models import Admin, AdminUsageLogs, Subscription
from app.models.admin import AdminDetails

type AdminRow = tuple[Admin, int | None, int | None]


class SQLSessionDirectory:
    def __init__(
        self,
        db: AsyncSession,
        *,
        with_metrics: bool,
        accepts: Callable[[Admin], bool],
        environment: Callable[[str], AdminDetails | None],
    ):
        self.db = db
        self.with_metrics = with_metrics
        self.accepts = accepts
        self.environment = environment

    def _metrics_statement(self):
        subscribers = (
            select(func.count(Subscription.uuid)).where(Subscription.admin_id == Admin.id).correlate(Admin).scalar_subquery()
        )
        archived_usage = (
            select(func.coalesce(func.sum(AdminUsageLogs.used_traffic_at_reset), 0))
            .where(AdminUsageLogs.admin_id == Admin.id)
            .correlate(Admin)
            .scalar_subquery()
        )
        return select(Admin, subscribers, archived_usage).options(selectinload(Admin.role))

    async def by_id(self, admin_id: int) -> AdminRow | None:
        if self.with_metrics:
            return (await self.db.execute(self._metrics_statement().where(Admin.id == admin_id))).one_or_none()
        admin = await get_admin_by_id(self.db, admin_id, load_users=False, load_usage_logs=False)
        return (admin, None, None) if admin is not None else None

    async def by_username(self, username: str) -> AdminRow | None:
        if self.with_metrics:
            return (await self.db.execute(self._metrics_statement().where(Admin.username == username))).one_or_none()
        admin = await get_admin(self.db, username, load_users=False, load_usage_logs=False)
        return (admin, None, None) if admin is not None else None

    def valid_binding(self, row: AdminRow) -> bool:
        return self.accepts(row[0])

    def view(self, row: AdminRow) -> AdminDetails:
        admin, subscribers, archived_usage = row
        if self.with_metrics:
            return build_admin_details(admin, total_users=subscribers, reseted_usage=archived_usage)
        return build_admin_details(admin)

    def environment_identity(self, username: str) -> AdminDetails | None:
        return self.environment(username)
