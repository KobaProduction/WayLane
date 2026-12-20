"""Shared async Valkey client for disposable panel data."""

import os

from valkey.asyncio import Valkey


class PanelCache:
    client: Valkey | None = None

    def start(self):
        host = os.getenv("WAYLANE_VALKEY_HOST")
        password = os.getenv("WAYLANE_VALKEY_PASSWORD")
        if host and password:
            self.client = Valkey(
                host=host, port=int(os.getenv("WAYLANE_VALKEY_PORT", "6379")), password=password,
                socket_connect_timeout=1, socket_timeout=1, retry_on_timeout=False,
            )

    async def stop(self):
        if self.client:
            await self.client.aclose()
            self.client = None


panel_cache = PanelCache()
