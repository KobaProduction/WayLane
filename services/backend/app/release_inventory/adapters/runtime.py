"""One refresh task per panel process, coordinated by the shared cache."""

import asyncio
import logging
import os
from functools import lru_cache
from hashlib import sha256

from valkey.asyncio import Valkey

from app.blazecore_release_catalog.adapters import GitHubAttestation, GitHubReleaseSource
from app.blazecore_release_catalog.application import Catalog
from app.blazecore_release_catalog.domain import Snapshot as Blaze
from app.db.base import SessionLocal
from app.node_oci_settings.adapters.ghcr import SharedKey, panel_key
from app.xray_release_catalog.adapters import catalog as xray
from app.xray_release_catalog.domain import Snapshot as Xray

from .cache import Inventory

logger = logging.getLogger(__name__)


@lru_cache(maxsize=1)
def catalog_for(key: SharedKey | None) -> Catalog:
    return Catalog(GitHubReleaseSource(GitHubAttestation(), key=key))


@lru_cache(maxsize=1)
def blaze_inventory(catalog: Catalog) -> Inventory[Blaze]:
    key = catalog.source.key
    scope = sha256(key.encrypted.encode()).hexdigest() if key else "public"
    return Inventory("blazecore:" + scope, Blaze, catalog.read)


class PanelInventories:
    def __init__(self):
        self.xray = Inventory("xray", Xray, xray.read)
        self.revisions: dict[str, str] = {}
        self.cache: Valkey | None = None
        self.task: asyncio.Task | None = None

    def start(self):
        host = os.getenv("WAYLANE_VALKEY_HOST")
        password = os.getenv("WAYLANE_VALKEY_PASSWORD")
        if not host or not password:
            return
        self.cache = Valkey(
            host=host, port=int(os.getenv("WAYLANE_VALKEY_PORT", "6379")), password=password,
            socket_connect_timeout=1, socket_timeout=1, retry_on_timeout=False,
        )
        self.task = asyncio.create_task(self._run(), name="panel-release-inventories")

    async def stop(self):
        if self.task:
            self.task.cancel()
            await asyncio.gather(self.task, return_exceptions=True)
            self.task = None
        if self.cache:
            await self.cache.aclose()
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
        await inventory.refresh(self.cache)
        if inventory.snapshot:
            self.revisions[engine] = inventory.snapshot.revision
        else:
            self.revisions.pop(engine, None)

    async def _run(self):
        while True:
            results = await asyncio.gather(
                self._refresh("xray", self.xray), self._refresh_blaze(), return_exceptions=True,
            )
            for engine, result in zip(("xray", "blazecore"), results, strict=True):
                if isinstance(result, Exception):
                    logger.warning("Cannot refresh %s inventory (%s)", engine, type(result).__name__)
            await asyncio.sleep(60)


inventories = PanelInventories()
