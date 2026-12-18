"""Translate signed administrator sessions into the existing API principal view."""
from collections.abc import Callable
from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.orm import selectinload

from app.admin_access.adapters.principal_metrics import PrincipalMetrics, metrics_columns, project_principal
from app.db import AsyncSession
from app.db.crud.admin import get_admin, get_admin_by_id
from app.db.models import Admin
from app.models.admin import AdminDetails


@dataclass(frozen=True, slots=True)
class SessionAccount:
    admin: Admin
    metrics: PrincipalMetrics | None = None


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

    async def _account_with_metrics(self, predicate) -> SessionAccount | None:
        statement = select(Admin, *metrics_columns(Admin.id)).options(selectinload(Admin.role)).where(predicate)
        row = (await self.db.execute(statement)).one_or_none()
        if row is None:
            return None
        account, subscribers, usage = row
        return SessionAccount(account, PrincipalMetrics(int(subscribers), int(usage)))

    async def by_id(self, admin_id: int) -> SessionAccount | None:
        if self.with_metrics:
            return await self._account_with_metrics(Admin.id == admin_id)
        admin = await get_admin_by_id(self.db, admin_id, load_users=False, load_usage_logs=False)
        return SessionAccount(admin) if admin is not None else None

    async def by_username(self, username: str) -> SessionAccount | None:
        if self.with_metrics:
            return await self._account_with_metrics(Admin.username == username)
        admin = await get_admin(self.db, username, load_users=False, load_usage_logs=False)
        return SessionAccount(admin) if admin is not None else None

    def valid_binding(self, row: SessionAccount) -> bool:
        return self.accepts(row.admin)

    def view(self, row: SessionAccount) -> AdminDetails:
        return project_principal(row.admin, row.metrics)

    def environment_identity(self, username: str) -> AdminDetails | None:
        return self.environment(username)
