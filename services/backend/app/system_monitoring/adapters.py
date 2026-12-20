import asyncio
import os
import time
from dataclasses import asdict
from datetime import UTC, datetime
from typing import TYPE_CHECKING

import psutil
from sqlalchemy import select

from app import __version__
from app.core_configs_catalog.adapters.inbound_options import active_xray_ids
from app.core_runtime.adapters.registry import core_manager
from app.db.crud.admin import build_admin_details, get_admin
from app.db.crud.general import get_system_usage
from app.db.crud.subscription import get_subscriptions_count_metrics
from app.db.models import SubscriptionStatus, node_agent_registrations
from app.host_rendering.adapters.inbounds import host_inbounds
from app.models.system import InboundSummary, SystemResourceStats, SystemSubscriptionsStats, WorkersHealth
from app.nats import is_nats_enabled
from app.nats.scheduler_rpc import scheduler_nats_client
from app.operation.permissions import PermissionDenied, enforce_permission, is_scope_all
from app.scheduler import scheduler_health
from config import runtime_settings

from .application import read_subscription_metrics, read_worker_health
from .domain import (
    Bandwidth,
    CPUStat,
    DiskStat,
    MemoryStat,
    MetricsSubject,
    MetricsViewer,
    NodeHeartbeat,
    SubscriptionCounts,
    WorkerStatus,
)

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
        return runtime_settings.role.runs_scheduler or is_nats_enabled()

    async def probe_scheduler(self) -> WorkerStatus:
        if not is_nats_enabled():
            return WorkerStatus(**scheduler_health())
        start = time.monotonic()
        try:
            result = await scheduler_nats_client.request("health_check", {}, 5.0)
            error = None if result.get("status") == "ok" else result.get("error") or "Scheduler unavailable"
        except Exception as exc:
            error = str(exc) or exc.__class__.__name__
        elapsed_ms = int((time.monotonic() - start) * 1000)
        return WorkerStatus("down" if error else "ok", elapsed_ms, error)

    def now(self) -> datetime:
        return datetime.now(UTC)

    async def read_node_heartbeats(self) -> list[NodeHeartbeat]:
        table = node_agent_registrations
        rows = (await self.db.execute(select(table.c.status, table.c.last_seen_at))).all()
        return [NodeHeartbeat(row.status, row.last_seen_at) for row in rows]


def cpu_usage() -> CPUStat:
    return CPUStat(cores=psutil.cpu_count(), percent=psutil.cpu_percent())


def memory_usage() -> MemoryStat:
    mem = psutil.virtual_memory()
    # Estimate active memory by excluding file cache when available.
    if hasattr(mem, "free") and hasattr(mem, "cached"):
        used = mem.total - mem.free - mem.cached
        # Guard against unexpected platform-specific values.
        if used < 0 or used > mem.total:
            used = mem.used
    else:
        used = mem.used

    return MemoryStat(total=mem.total, used=used, free=mem.available)


def disk_usage(path: str | None = None) -> DiskStat:
    usage_path = path or os.path.abspath(os.sep)
    try:
        disk = psutil.disk_usage(usage_path)
    except Exception:
        # Fallback to the current working directory if root path is unavailable.
        disk = psutil.disk_usage(".")

    return DiskStat(total=disk.total, used=disk.used, free=disk.free)


def get_uptime() -> int:
    pid = os.getpid()
    process = psutil.Process(pid)
    create_time = process.create_time()
    return int(time.time() - create_time)


async def read_resource_view() -> SystemResourceStats:
    mem, cpu, disk, uptime = await asyncio.gather(
        asyncio.to_thread(memory_usage), asyncio.to_thread(cpu_usage),
        asyncio.to_thread(disk_usage), asyncio.to_thread(get_uptime),
    )
    return SystemResourceStats(
        version=__version__, uptime_seconds=uptime, mem_total=mem.total, mem_used=mem.used,
        disk_total=disk.total, disk_used=disk.used, cpu_cores=cpu.cores, cpu_usage=cpu.percent,
    )


async def read_subscription_view(
    db: AsyncSession, admin: AdminDetails, username: str | None,
) -> SystemSubscriptionsStats:
    snapshot = await read_subscription_metrics(SqlSubscriptionMetricsReader(db), metrics_viewer(admin, username), username)
    counts, bandwidth = snapshot.counts, snapshot.bandwidth
    return SystemSubscriptionsStats(
        total_subscriptions=counts.total,
        online_subscriptions=counts.online,
        active_subscriptions=counts.active,
        disabled_subscriptions=counts.disabled,
        expired_subscriptions=counts.expired,
        limited_subscriptions=counts.limited,
        on_hold_subscriptions=counts.on_hold,
        incoming_bandwidth=bandwidth.incoming,
        outgoing_bandwidth=bandwidth.outgoing,
    )


async def read_workers_view(db: AsyncSession) -> WorkersHealth:
    snapshot = await read_worker_health(SqlNatsWorkerHealthReader(db))
    return WorkersHealth(**asdict(snapshot))


async def read_inbound_names(db) -> list[str]:
    return list(await core_manager.get_inbounds_by_tag(await active_xray_ids(db)))


def _inbound_details(tag: str, data: dict) -> InboundSummary:
    protocol = data.get("protocol", "")
    values = {"tag": tag, "protocol": protocol, "network": data.get("network")}
    if protocol == "wireguard":
        addresses = data.get("address")
        values.update(
            wireguard_public_key=data.get("public_key") or None,
            wireguard_private_key=data.get("private_key") or None,
            wireguard_pre_shared_key=data.get("pre_shared_key") or None,
            wireguard_listen_port=data.get("listen_port"),
            wireguard_addresses=list(addresses) if isinstance(addresses, list) else None,
        )
    return InboundSummary(**values)


async def read_inbound_details(db) -> list[InboundSummary]:
    inbounds = await host_inbounds(db)
    return [_inbound_details(tag, data) for tag, data in sorted(inbounds.items())]
