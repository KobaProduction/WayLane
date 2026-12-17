from fastapi import APIRouter, Depends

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
from app.operation import OperatorType
from app.operation.system import SystemOperation
from app.utils import responses

from .authentication import require_permission

system_operator = SystemOperation(operator_type=OperatorType.API)
router = APIRouter(tags=["System"], prefix="/api", responses={401: responses._401})


@router.get("/system", response_model=SystemStats)
async def get_system_stats(
    admin_username: str | None = None,
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("system", "read")),
):
    """Fetch system stats including memory, CPU, disk, and subscription metrics."""
    return await system_operator.get_system_stats(db, admin=admin, admin_username=admin_username)


@router.get("/system/resources", response_model=SystemResourceStats)
async def get_system_resource_stats(
    _: AdminDetails = Depends(require_permission("system", "read")),
):
    """Fetch system resource stats without subscription metrics."""
    return await system_operator.get_system_resource_stats()


@router.get("/system/subscriptions", response_model=SystemSubscriptionsStats)
async def get_system_subscriptions_stats(
    admin_username: str | None = None,
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("subscriptions", "read")),
):
    """Fetch subscription stats and traffic metrics without system resource stats."""
    return await system_operator.get_system_subscriptions_stats(db, admin=admin, admin_username=admin_username)


@router.get("/inbounds", response_model=list[str])
async def get_inbounds(_: AdminDetails = Depends(require_permission("system", "read"))):
    """Retrieve inbound configurations grouped by protocol."""
    return await system_operator.get_inbounds()


@router.get("/inbounds/details", response_model=list[InboundSummary])
async def get_inbound_details(_: AdminDetails = Depends(require_permission("system", "read"))):
    """Retrieve lightweight inbound metadata for dashboard forms."""
    return await system_operator.get_inbound_details()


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
    return await system_operator.get_workers_health(db)
