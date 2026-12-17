import time
from datetime import UTC, datetime
from typing import TYPE_CHECKING

from sqlalchemy import select

from app.db.crud.admin import build_admin_details, get_admin
from app.db.crud.general import get_system_usage
from app.db.crud.subscription import get_subscriptions_count_metrics
from app.db.models import SubscriptionStatus, node_agent_registrations
from app.nats import is_nats_enabled
from app.nats.scheduler_rpc import scheduler_nats_client
from app.operation.permissions import PermissionDenied, enforce_permission, is_scope_all

from .domain import Bandwidth, MetricsSubject, MetricsViewer, NodeHeartbeat, SubscriptionCounts, WorkerStatus

if TYPE_CHECKING:
    from datetime import timedelta

    from app.db import AsyncSession
    from app.models.admin import AdminDetails


_METRIC_STATUSES = [
    SubscriptionStatus.active,
    SubscriptionStatus.disabled,
    SubscriptionStatus.on_hold,
    SubscriptionStatus.expired,
    SubscriptionStatus.limited,
]


def metrics_viewer(admin: AdminDetails, username: str | None) -> MetricsViewer:
    may_read_admins = False
    if username and not admin.is_owner:
        try:
            enforce_permission(admin, "admins", "read")
            may_read_admins = True
        except PermissionDenied:
            pass
    may_read_all = not username and not admin.is_owner and is_scope_all(admin, "subscriptions", "read")
    return MetricsViewer(MetricsSubject(admin.id, admin.used_traffic), admin.is_owner, may_read_admins, may_read_all)


class SqlSubscriptionMetricsReader:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def find_admin(self, username: str) -> MetricsSubject | None:
        row = await get_admin(self.db, username, load_users=False, load_usage_logs=False)
        if row is None:
            return None
        admin = build_admin_details(row)
        return MetricsSubject(admin.id, admin.used_traffic)

    async def read_global_bandwidth(self) -> Bandwidth | None:
        row = await get_system_usage(self.db)
        return Bandwidth(row.uplink, row.downlink) if row is not None else None

    async def count_subscriptions(self, admin_id: int | None, online_window: timedelta) -> SubscriptionCounts:
        counts, online = await get_subscriptions_count_metrics(self.db, _METRIC_STATUSES, online_window, admin_id)
        return SubscriptionCounts(
            total=counts["total"],
            online=online,
            active=counts[SubscriptionStatus.active.value],
            disabled=counts[SubscriptionStatus.disabled.value],
            expired=counts[SubscriptionStatus.expired.value],
            limited=counts[SubscriptionStatus.limited.value],
            on_hold=counts[SubscriptionStatus.on_hold.value],
        )


class SqlNatsWorkerHealthReader:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    def scheduler_enabled(self) -> bool:
        return is_nats_enabled()

    async def probe_scheduler(self) -> WorkerStatus:
        request = scheduler_nats_client.request("health_check", {}, 5.0)
        start = time.monotonic()
        try:
            await request
        except Exception as exc:
            elapsed_ms = int((time.monotonic() - start) * 1000)
            return WorkerStatus("down", elapsed_ms, str(exc) or exc.__class__.__name__)
        elapsed_ms = int((time.monotonic() - start) * 1000)
        return WorkerStatus("ok", elapsed_ms)

    def now(self) -> datetime:
        return datetime.now(UTC)

    async def read_node_heartbeats(self) -> list[NodeHeartbeat]:
        table = node_agent_registrations
        rows = (await self.db.execute(select(table.c.status, table.c.last_seen_at))).all()
        return [NodeHeartbeat(row.status, row.last_seen_at) for row in rows]
