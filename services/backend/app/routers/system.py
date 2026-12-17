import asyncio

from fastapi import APIRouter, Depends, HTTPException

from app.db import AsyncSession, get_db
from app.db.crud.wireguard import get_subnet_usage
from app.models.admin import AdminDetails
from app.models.system import (
    InboundSummary,
    SystemResourceStats,
    SystemStats,
    SystemSubscriptionsStats,
    WireGuardSubnetUsage,
    WorkersHealth,
)
from app.system_monitoring.adapters import (
    read_inbound_details,
    read_inbound_names,
    read_resource_view,
    read_subscription_view,
    read_workers_view,
)
from app.system_monitoring.application import MetricsAdminNotFoundError
from app.utils import responses

from .authentication import require_permission

router = APIRouter(tags=["System"], prefix="/api", responses={401: responses._401})


async def _subscription_view_or_404(db: AsyncSession, admin: AdminDetails, username: str | None):
    try:
        return await read_subscription_view(db, admin, username)
    except MetricsAdminNotFoundError:
        raise HTTPException(status_code=404, detail="Admin not found") from None


@router.get("/system", response_model=SystemStats)
async def get_system_stats(
    admin_username: str | None = None,
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("system", "read")),
):
    """Fetch system stats including memory, CPU, disk, and subscription metrics."""
    resource, subscriptions = await asyncio.gather(
        read_resource_view(), _subscription_view_or_404(db, admin, admin_username),
    )
    return SystemStats(**resource.model_dump(), **subscriptions.model_dump())


@router.get("/system/resources", response_model=SystemResourceStats)
async def get_system_resource_stats(
    _: AdminDetails = Depends(require_permission("system", "read")),
):
    """Fetch system resource stats without subscription metrics."""
    return await read_resource_view()


@router.get("/system/subscriptions", response_model=SystemSubscriptionsStats)
async def get_system_subscriptions_stats(
    admin_username: str | None = None,
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("subscriptions", "read")),
):
    """Fetch subscription stats and traffic metrics without system resource stats."""
    return await _subscription_view_or_404(db, admin, admin_username)


@router.get("/inbounds", response_model=list[str])
async def get_inbounds(_: AdminDetails = Depends(require_permission("system", "read"))):
    """Retrieve inbound configurations grouped by protocol."""
    return await read_inbound_names()


@router.get("/inbounds/details", response_model=list[InboundSummary])
async def get_inbound_details(_: AdminDetails = Depends(require_permission("system", "read"))):
    """Retrieve lightweight inbound metadata for dashboard forms."""
    return await read_inbound_details()


@router.get("/wireguard/subnets", response_model=list[WireGuardSubnetUsage])
async def get_wireguard_subnets(
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "read")),
):
    """Per-subnet WireGuard address usage: capacity, used/free counts and the first free IPs."""
    return await get_subnet_usage(db)


@router.get("/workers/health", response_model=WorkersHealth)
async def get_workers_health(
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("system", "read")),
):
    """Scheduler NATS health and independent UUID-first Node WSS heartbeat.

    A Node heartbeat is not a Node RPC health check; stale/absent heartbeat
    cannot be reported as a healthy live transport.
    """
    return await read_workers_view(db)
