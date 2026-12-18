"""Schedule a public desired generation without delivering, exposing or changing hydrated secrets."""

from .domain import (
    AgentReport,
    Change,
    Deploy,
    StateConflict,
    check_deploy,
    check_desired_change,
    deploy_queue,
    desired_queue,
)
from .ports import AgentExchange, ControlState, ProfileGuard


class XrayControl:
    def __init__(self, state: ControlState, profiles: ProfileGuard, default_image: str):
        self.state, self.profiles, self.default_image = state, profiles, default_image

    async def status(self, node: str):
        status = await self.state.public_status(node)
        return {"configured": False} if status is None else {"configured": True, **status}

    async def change(self, command: Change):
        await self.state.begin()
        if not (await self.state.node(command.node)).approved:
            raise StateConflict("Only approved Nodes accept Xray changes")
        previous = await self.state.current(command.node, row_lock=True)
        check_desired_change(command, previous)
        if command.config is not None:
            await self.profiles.raw(command.node, command.config)
        queued = desired_queue(command, previous, self.default_image)
        await self._write(command.node, queued, previous)
        return queued.acknowledgement()

    async def _write(self, node, queued, previous):
        generation = previous.generation if previous else None
        if not await self.state.write_and_commit(node, queued, expected_generation=generation):
            raise StateConflict("Xray generation changed; reload Node status before applying")

    async def deploy(self, command: Deploy):
        await self.state.begin()
        node = await self.state.node(command.node)
        if not node.approved:
            raise StateConflict("Only approved Nodes accept Xray profiles")
        if not node.binary:
            raise StateConflict("Node does not advertise Xray binary control")
        previous = await self.state.current(command.node, row_lock=True)
        check_deploy(command, previous)
        saved = await self.profiles.saved(command)
        queued = deploy_queue(saved, previous, self.default_image)
        await self._write(command.node, queued, previous)
        return {"status": "pending", "action": "deploy", "generation": queued.generation,
                "source_core_id": saved.key, "source_core_name": saved.name}


class XrayAgent:
    """Direct in-process projection and report; callers must have authenticated the agent first."""

    def __init__(self, exchange: AgentExchange):
        self.exchange = exchange

    async def desired(self, node: str):
        desired = await self.exchange.desired(node)
        if desired is None:
            return {"configured": False}
        if desired.action == "sync_users":
            raise StateConflict("Managed Xray subscription sync requires negotiated binary control")
        config = await self.exchange.compose_config(node, desired)
        certificates = await self.exchange.certificates(node)
        return desired.effective(config, certificates)

    async def report(self, report: AgentReport):
        await self.exchange.lock()
        applied, error = report.reconcile(await self.exchange.previous_report(report.node))
        if not await self.exchange.record_and_commit(report, applied, error):
            raise StateConflict("Stale Xray desired generation")
        return {"accepted": True, "generation": report.generation}
