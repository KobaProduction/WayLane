"""Orchestrate changes under the shared node lock. Nothing is applied to a live node here."""

from .domain import (
    DesiredChange,
    InvalidSelection,
    ProfileChange,
    StateConflict,
    authorize_desired,
    desired_view,
    next_generation,
)
from .ports import BlazeState


class BlazeControl:
    def __init__(self, state: BlazeState, stable_image: str, maximum: int):
        self.state, self.stable_image, self.maximum = state, stable_image, maximum

    async def get_desired(self, node: str):
        return desired_view(await self.state.desired(node, lock=False))

    async def change_desired(self, command: DesiredChange):
        caps = await self.state.lock_node(command.node)
        authorize_desired(caps, command, self.stable_image)
        previous = await self.state.desired(command.node, lock=True)
        generation = next_generation(previous, command, self.maximum)
        await self.state.write_desired(command, generation, exists=bool(previous))
        await self.state.invalidate_billing(command.node)
        if command.preserve_configuration:
            await self.state.retain_configuration(command.node, generation)
        else:
            await self.state.drop_configuration(command.node)
        await self.state.commit()
        return {"generation": generation, "status": "pending", "experimental": True, "action": command.action}

    async def get_profile(self, node: str):
        return await self.state.public_profile(node)

    async def change_profile(self, command: ProfileChange):
        if not await self.state.lock_running(command.node, command.generation):
            raise StateConflict("Running Stable BlazeCore required")
        if not await self.state.supports_profiles(command.node):
            raise StateConflict("Node must support BlazeCore profile reload")
        previous = await self.state.lock_profile(command.node)
        revision = previous["revision"] if previous else 0
        if revision != command.expected_revision or revision >= self.maximum:
            raise StateConflict("Reload current profile revision")
        await self.state.reject_queued(command.node, command.generation)
        if self.state.has_document(previous):
            raise StateConflict("A document profile requires a checked configuration operation")
        if set(command.ports.values()).intersection(self.state.native_ports(previous)):
            raise InvalidSelection("TLS ports collide with the native configuration")
        cert = await self.state.certificate_revision(command.preset_id, command.host) if command.ports else None
        await self.state.write_profile(command, revision + 1, cert, exists=bool(previous))
        await self.state.invalidate_billing(command.node)
        await self.state.commit()
        return {"generation": command.generation, "revision": revision + 1, "status": "pending"}

    async def get_access(self, node: str):
        row = await self.state.group(node)
        return {"group_id": row["group_id"] if row else None, "generation": row["generation"] if row else None,
                "experimental": True, "billing": await self.state.billing()}

    async def set_access(self, node: str, generation: int, group_id: int | None):
        if not await self.state.lock_running(node, generation):
            raise StateConflict("Running Stable BlazeCore with access capability required")
        if group_id is not None and not await self.state.enabled_group(group_id):
            raise InvalidSelection("Enabled subscription group required")
        await self.state.replace_group(node, generation, group_id)
        await self.state.invalidate_billing(node)
        await self.state.commit()
        return {"group_id": group_id, "generation": generation, "experimental": True,
                "billing": await self.state.billing()}
