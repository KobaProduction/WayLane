"""Read redacted AWG status or enqueue one generation in the original transaction."""

from collections.abc import Callable

from .domain import Change, StateConflict, checked_capabilities, checked_config
from .ports import DesiredState


class AWGControl:
    def __init__(self, state: DesiredState, endpoint_capability: str, requires_endpoint: Callable[[dict | None], bool]):
        self.state = state
        self.endpoint_capability = endpoint_capability
        self.requires_endpoint = requires_endpoint

    async def status(self, node: str):
        public = await self.state.public_status(node)
        return {"configured": False} if public is None else {"configured": True, **public}

    async def change(self, command: Change):
        await self.state.lock()
        capabilities = checked_capabilities(await self.state.approved_capabilities(command.node))
        previous = await self.state.current(command.node)
        config = checked_config(command, previous)
        if self.requires_endpoint(config) and self.endpoint_capability not in capabilities:
            raise StateConflict("Node must support AWG peer endpoints before applying this profile")
        generation = previous.generation + 1 if previous else 1
        await self.state.persist(command.node, command.action, generation, config, exists=previous is not None)
        return {"generation": generation, "status": "pending", "action": command.action}
