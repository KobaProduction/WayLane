"""One refresh task per panel process, coordinated by the shared cache."""

import asyncio
import logging
from functools import lru_cache
from hashlib import sha256

from valkey.asyncio import Valkey

from app.blazecore_release_catalog.adapters import GitHubAttestation, GitHubReleaseSource
from app.blazecore_release_catalog.application import Catalog
from app.blazecore_release_catalog.domain import Snapshot as Blaze
from app.db.base import SessionLocal
from app.db.panel_cache import panel_cache
from app.node_oci_settings.adapters.ghcr import SharedKey, panel_key
from app.xray_release_catalog.adapters import catalog as xray
from app.xray_release_catalog.domain import Snapshot as Xray

from .blaze import BlazeInventory
from .cache import Inventory

logger = logging.getLogger(__name__)


@lru_cache(maxsize=1)
def catalog_for(key: SharedKey | None) -> Catalog:
    return Catalog(GitHubReleaseSource(GitHubAttestation(), key=key))


@lru_cache(maxsize=1)
def blaze_inventory(catalog: Catalog) -> Inventory[Blaze]:
    key = catalog.source.key
    scope = sha256(key.encrypted.encode()).hexdigest() if key else "public"
    return BlazeInventory("blazecore:" + scope, catalog)


class PanelInventories:
    def __init__(self):
        self.xray = Inventory("xray", Xray, xray.read)
        self.revisions: dict[str, str] = {}
        self.cache: Valkey | None = None
        self.task: asyncio.Task | None = None

    def start(self):
        self.cache = panel_cache.client
        self.task = asyncio.create_task(self._run(), name="panel-release-inventories")

    async def stop(self):
        if self.task:
            self.task.cancel()
            await asyncio.gather(self.task, return_exceptions=True)
            self.task = None
        self.cache = None
        self.revisions.clear()
        blaze_inventory.cache_clear()
        catalog_for.cache_clear()

    async def _refresh_blaze(self):
        async with SessionLocal() as db:
            key = await panel_key(db)
        inventory = blaze_inventory(catalog_for(key))
        await self._refresh("blazecore", inventory)

    async def _refresh(self, engine, inventory):
        if self.cache is None and inventory.snapshot is None:
            return
        await inventory.refresh(self.cache)
        if inventory.snapshot:
            self.revisions[engine] = inventory.snapshot.revision
        else:
            self.revisions.pop(engine, None)

    async def _run(self):
        # Without shared storage, the first request loads each catalog on demand.
        if self.cache is None:
            await asyncio.sleep(60)
        while True:
            results = await asyncio.gather(
                self._refresh("xray", self.xray), self._refresh_blaze(), return_exceptions=True,
            )
            for engine, result in zip(("xray", "blazecore"), results, strict=True):
                if isinstance(result, Exception):
                    logger.warning("Cannot refresh %s inventory (%s)", engine, type(result).__name__)
            await asyncio.sleep(60)


inventories = PanelInventories()
