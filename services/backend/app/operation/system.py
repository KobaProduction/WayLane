import asyncio
from dataclasses import asdict

from fastapi import HTTPException

from app import __version__
from app.core.manager import core_manager
from app.db import AsyncSession
from app.models.admin import AdminDetails
from app.models.system import InboundSummary, SystemResourceStats, SystemStats, SystemSubscriptionsStats, WorkersHealth
from app.system_monitoring.adapters import SqlNatsWorkerHealthReader, SqlSubscriptionMetricsReader, metrics_viewer
from app.system_monitoring.application import MetricsAdminNotFoundError, read_subscription_metrics, read_worker_health
from app.utils.system import cpu_usage, disk_usage, get_uptime, memory_usage

from . import BaseOperation


class SystemOperation(BaseOperation):
    @staticmethod
    async def get_system_resource_stats() -> SystemResourceStats:
        """Fetch system resource stats without subscription metrics."""
        mem_task = asyncio.create_task(asyncio.to_thread(memory_usage))
        cpu_task = asyncio.create_task(asyncio.to_thread(cpu_usage))
        disk_task = asyncio.create_task(asyncio.to_thread(disk_usage))
        uptime_task = asyncio.create_task(asyncio.to_thread(get_uptime))

        mem, cpu, disk, uptime_seconds = await asyncio.gather(mem_task, cpu_task, disk_task, uptime_task)

        return SystemResourceStats(
            version=__version__,
            uptime_seconds=uptime_seconds,
            mem_total=mem.total,
            mem_used=mem.used,
            disk_total=disk.total,
            disk_used=disk.used,
            cpu_cores=cpu.cores,
            cpu_usage=cpu.percent,
        )

    @staticmethod
    async def get_system_subscriptions_stats(
        db: AsyncSession, admin: AdminDetails, admin_username: str | None = None
    ) -> SystemSubscriptionsStats:
        """Fetch subscription counts and traffic metrics, scoped to the requesting admin."""
        reader = SqlSubscriptionMetricsReader(db)
        try:
            snapshot = await read_subscription_metrics(reader, metrics_viewer(admin, admin_username), admin_username)
        except MetricsAdminNotFoundError:
            raise HTTPException(status_code=404, detail="Admin not found") from None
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

    @staticmethod
    async def get_workers_health(db: AsyncSession) -> WorkersHealth:
        snapshot = await read_worker_health(SqlNatsWorkerHealthReader(db))
        return WorkersHealth(**asdict(snapshot))

    @staticmethod
    async def get_system_stats(db: AsyncSession, admin: AdminDetails, admin_username: str | None = None) -> SystemStats:
        """Fetch system stats including memory, CPU, disk, and subscription metrics."""
        resource_stats, subscription_stats = await asyncio.gather(
            SystemOperation.get_system_resource_stats(),
            SystemOperation.get_system_subscriptions_stats(db, admin=admin, admin_username=admin_username),
        )
        return SystemStats(**resource_stats.model_dump(), **subscription_stats.model_dump())

    @staticmethod
    async def get_inbounds() -> list[str]:
        return await core_manager.get_inbounds()

    @staticmethod
    async def get_inbound_details() -> list[InboundSummary]:
        inbounds = await core_manager.get_inbounds_by_tag()
        summaries: list[InboundSummary] = []
        for tag, data in sorted(inbounds.items()):
            protocol = data.get("protocol", "")
            kwargs: dict = {"tag": tag, "protocol": protocol, "network": data.get("network")}
            if protocol == "wireguard":
                addrs = data.get("address")
                kwargs["wireguard_public_key"] = data.get("public_key") or None
                kwargs["wireguard_private_key"] = data.get("private_key") or None
                kwargs["wireguard_pre_shared_key"] = data.get("pre_shared_key") or None
                kwargs["wireguard_listen_port"] = data.get("listen_port")
                kwargs["wireguard_addresses"] = list(addrs) if isinstance(addrs, list) else None
            summaries.append(InboundSummary(**kwargs))
        return summaries
