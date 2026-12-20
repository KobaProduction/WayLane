"""Keep each managed change and its generation bump in the same unit of work."""

from collections.abc import Callable
from datetime import datetime

from .domain import (
    Conflict,
    InvalidResource,
    Refresh,
    ResourceMissing,
    checked_inbound,
    checked_mutable,
    checked_users,
    inbound_view,
    refresh_generation,
)
from .ports import Documents, Resources, RuntimeRefresh


async def lock_mutable(resources: Resources, node: str, revision: int):
    await resources.begin()
    if not await resources.approved(node):
        raise Conflict("Only approved Agents can change Xray resources")
    return checked_mutable(await resources.current(node), revision)


async def queue_runtime_refresh(
    state: RuntimeRefresh, node: str, now: Callable[[], datetime], *, expected_generation: int | None = None,
) -> bool:
    """Queue only the observed eligible state; transaction belongs to caller."""
    current = await state.refresh_candidate(node)
    generation = refresh_generation(current)
    if current is None or generation is None:
        return False
    if expected_generation is not None and current.generation != expected_generation:
        return False
    return await state.queue_refresh(node, current, Refresh(generation, now()))


class XrayResources:
    def __init__(self, resources: Resources, documents: Documents, managed_limit: int, protocols: frozenset[str]):
        self.resources, self.documents = resources, documents
        self.managed_limit, self.protocols = managed_limit, protocols

    async def inbounds(self, node: str):
        current = await self.resources.current(node)
        return {"inbounds": inbound_view(current.config if current else None)}

    async def managed(self, node: str):
        return {"inbound_tags": await self.resources.inbound_tags(node)}

    async def enable(self, node: str, tag: str, revision: int):
        current = await lock_mutable(self.resources, node, revision)
        if not tag or len(tag) > 128:
            raise InvalidResource("Invalid managed Xray inbound tag")
        if not await self.resources.wss(node):
            raise Conflict("Node does not advertise Xray WSS control")
        checked_inbound(self.documents.inbound(current.config, tag), self.protocols)
        if not await self.resources.inbound_registered(tag):
            raise Conflict("Register the inbound tag in the subscription Groups catalog first")
        tags = await self.resources.inbound_tags(node)
        if tag in tags:
            raise Conflict("Inbound already has managed subscription admission")
        if len(tags) >= self.managed_limit:
            raise Conflict("Too many managed Xray inbounds")
        await self.resources.add_inbound(node, tag)
        return {"inbound_tag": tag, **await self._queue(node, current)}

    async def disable(self, node: str, tag: str, revision: int):
        current = await lock_mutable(self.resources, node, revision)
        if not await self.resources.remove_inbound(node, tag):
            raise ResourceMissing("Managed Xray inbound binding not found")
        return {"inbound_tag": tag, **await self._queue(node, current)}

    async def set_routing(self, node: str, revision: int, source: int):
        current = await lock_mutable(self.resources, node, revision)
        config, count = await self.documents.routing(current.config, source)
        return {**await self._queue(node, current, config), "core_id": source, "rule_count": count}

    async def set_users(self, node: str, tag: str, revision: int, users: list):
        await self.resources.begin()
        if not await self.resources.approved(node):
            raise Conflict("Only approved Agents can synchronize Xray users")
        if tag in await self.resources.inbound_tags(node):
            raise Conflict("This inbound is owned by automatic subscription synchronization")
        current = checked_users(await self.resources.current(node), revision)
        config = self.documents.users(current.config, tag, users)
        return {**await self._queue(node, current, config), "inbound_tag": tag, "user_count": len(users)}

    async def _queue(self, node, current, config=None):
        generation = current.generation + 1
        if not await self.resources.queue(node, generation, config, expected_runtime_status=current.status):
            await self.resources.rollback()
            raise Conflict("Xray state is stale or a change is pending")
        await self.resources.commit()
        return {"generation": generation, "status": "pending"}
