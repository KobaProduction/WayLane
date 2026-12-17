"""Route both TLS rotation sources through confirmed, deferrable delivery."""

from datetime import datetime

from .domain import Dispatch, retry_at
from .ports import RefreshStore


class XrayCertificateRefresh:
    def __init__(self, store: RefreshStore) -> None:
        self.store = store

    async def stage(self, preset: str, now: datetime) -> Dispatch:
        nodes = sorted(set(await self.store.bound_nodes(preset)))
        queued = deferred = 0
        for node in nodes:
            target = await self.store.lock_target(node)
            if target is None or target.stopped or not await self.store.still_bound(node, [preset]):
                continue
            if not target.busy and await self.store.queue(node, target):
                await self.store.retire_all(node)
                queued += 1
            else:
                await self.store.mark(node, preset, retry_at(now, 0))
                deferred += 1
        return Dispatch(len(nodes), queued, deferred)

    async def retry(self, node: str, now: datetime) -> bool:
        # Acquire locks in the same order as the certificate writer: desired first, then ledger.
        target = await self.store.lock_target(node)
        items = await self.store.due_for_node(node, now)
        if not items:
            return False
        if target is None or target.stopped:
            await self.store.retire_all(node)
            return False
        active = await self._still_bound_intents(node, items)
        if not active:
            return False
        if not target.busy and await self.store.queue(node, target):
            # One generation hydrates all current certificate bindings for this node.
            await self.store.retire_all(node)
            return True
        for item in active:
            await self.store.backoff(node, item, retry_at(now, item.attempts + 1))
        return False

    async def _still_bound_intents(self, node: str, items):
        remaining = await self.store.still_bound(node, [item.preset for item in items])
        active = []
        for item in items:
            if item.preset in remaining:
                active.append(item)
            else:
                await self.store.retire(node, item.preset)
        return active
