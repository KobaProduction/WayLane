from app.nats import leader
from app.nats.rpc_client import NatsRpcClient
from app.nats.rpc_service import BaseRpcService
from app.observability.adapters.logging import get_logger
from app.scheduler import scheduler_health
from config import nats_settings, runtime_settings

logger = get_logger("scheduler-nats")


class SchedulerRpcService(BaseRpcService):
    async def _handle_rpc(self, msg):
        # A broadcast health request must be answered only by the active job owner.
        if leader.needs_job_leader() and not leader.is_job_leader():
            return
        await super()._handle_rpc(msg)

    async def _health_check(self, _: dict) -> dict:
        return scheduler_health()


scheduler_nats_client = NatsRpcClient(
    nats_settings.scheduler_rpc_subject,
    nats_settings.scheduler_rpc_timeout,
    error_message="Scheduler RPC error",
)
_scheduler_rpc_service = SchedulerRpcService(
    subject=nats_settings.scheduler_rpc_subject,
    logger=logger,
    role_check=lambda: runtime_settings.role.runs_scheduler,
    start_msg="Scheduler RPC service started",
    stop_msg="Scheduler RPC service stopped",
)


async def start_scheduler_rpc():
    await _scheduler_rpc_service.start()


async def stop_scheduler_rpc():
    await _scheduler_rpc_service.stop()
