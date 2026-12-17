"""Registry CRUD with credential and default selection consistency in one transaction."""

from .domain import Change, InvalidRegistry, NodeMissing, Registry, RegistryConflict, registry_view, select_secret
from .ports import RegistryStore


class RegistrySettings:
    def __init__(self, store: RegistryStore, official: str, custom_limit: int):
        self.store, self.official, self.custom_limit = store, official, custom_limit

    async def listing(self, node: str):
        await self._node(node, lock=False)
        preferred = await self.store.preferred(node) or self.official
        stored = await self.store.registries(node)
        shared = await self.store.shared_username()
        values = {row.repository: registry_view(row, preferred, self.official, shared) for row in stored}
        values.setdefault(self.official, registry_view(Registry(self.official, "", False), preferred,
                                                       self.official, shared))
        return {"registries": sorted(values.values(), key=lambda row: (not row["official"], row["repository"])),
                "default_repository": preferred}

    async def save(self, change: Change):
        await self._node(change.node, lock=True)
        if await self.store.active_repository(change.node) == change.repository:
            raise RegistryConflict("Cannot edit registry credentials while its Node update is active")
        current = await self.store.credentials(change.node, change.repository)
        if (current is None and change.repository != self.official
                and await self.store.custom_count(change.node, self.official) >= self.custom_limit):
            raise RegistryConflict("Maximum 16 custom registries per Node")
        next_credentials = select_secret(change, current, self.store.protect)
        await self.store.save(change.node, change.repository, next_credentials, exists=current is not None)
        if change.make_default:
            await self.store.select(change.node, change.repository)
        await self.store.commit()
        return await self.listing(change.node)

    async def select(self, node: str, repository: str):
        await self._node(node, lock=True)
        if repository != self.official and not await self.store.exists(node, repository):
            raise InvalidRegistry("Registry not configured for selected Node")
        await self.store.select(node, repository)
        await self.store.commit()
        return await self.listing(node)

    async def remove(self, node: str, repository: str):
        await self._node(node, lock=True)
        if await self.store.active_repository(node) == repository:
            raise RegistryConflict("Registry is used by an active Node update")
        await self.store.remove(node, repository, self.official)
        await self.store.commit()
        return await self.listing(node)

    async def _node(self, node, *, lock):
        if not await self.store.node(node, lock=lock):
            raise NodeMissing("Node not found")
