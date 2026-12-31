import json
from asyncio import Lock
from copy import deepcopy

import nats
from aiocache import cached
from nats.js.client import JetStreamContext
from nats.js.kv import KeyValue
from sqlalchemy.ext.asyncio import AsyncSession

from app import on_shutdown, on_startup
from app.core_configs_catalog.adapters.inbound_options import host_sources
from app.core_runtime.adapters.registry import core_manager
from app.db import GetDB
from app.db.crud.host import get_host_by_id, get_hosts, upsert_inbounds
from app.host_catalog.application import HostConfigPreparation
from app.host_catalog.domain import HostConfigPreparationFailed, HostRenderCandidate
from app.models.host import BaseHost
from app.models.subscription import SubscriptionInboundData
from app.nats import is_multi_worker, is_nats_enabled
from app.nats.client import setup_nats_kv
from app.nats.kv_cas import is_kv_miss
from app.nats.message import MessageTopic
from app.nats.router import router
from app.observability.adapters.logging import get_logger
from app.subscription.adapters.config_cache import clear_sub_config_cache

from .inbounds import host_inbounds
from .projection import project_subscription_inbound


async def _prepare_subscription_inbound_data(
    host: BaseHost,
    down_settings: SubscriptionInboundData | None = None,
    omit_download_settings: bool = False,
    *, inbounds: dict | None = None,
) -> SubscriptionInboundData:
    """Read the inbound, then project its client settings without any cache/SQL effects."""
    inbound = inbounds[host.inbound_tag] if inbounds is not None else await core_manager.get_inbound_by_tag(host.inbound_tag)
    return project_subscription_inbound(host, inbound, down_settings, omit_download_settings)


class _HostSubscriptionPreparation:
    def __init__(self, db: AsyncSession, host: BaseHost, logger, inbounds: dict) -> None:
        self.inbounds = inbounds
        self.db = db
        self.host = host
        self.logger = logger
        self._download = None

    def download_reference(self) -> int | None:
        transport = self.host.transport_settings
        return transport.xhttp_settings.download_settings if transport and transport.xhttp_settings else None

    async def lookup_download(self, reference: int) -> HostRenderCandidate | None:
        self._download = await get_host_by_id(self.db, reference)
        if self._download is None:
            return None
        return HostRenderCandidate(self._download.inbound_tag, self._download.is_disabled)

    def warn_unavailable_download(self, reference: int) -> None:
        self.logger.warning(
            f'Download host "{reference}" of host "{self.host.id}" is missing or its inbound is gone, '
            "serving the host without it"
        )

    async def prepare_download(self, reference: int) -> SubscriptionInboundData | None:
        try:
            return await _prepare_subscription_inbound_data(BaseHost.model_validate(self._download), inbounds=self.inbounds)
        except Exception as exc:
            self.logger.warning(
                f'Download host "{reference}" of host "{self.host.id}" is invalid, serving the host without it: {exc!r}'
            )
            return None

    async def prepare_host(
        self, downstream: SubscriptionInboundData | None, *, omit_download_settings: bool
    ) -> SubscriptionInboundData:
        try:
            return await _prepare_subscription_inbound_data(
                self.host, downstream, omit_download_settings=omit_download_settings, inbounds=self.inbounds
            )
        except Exception as exc:
            self.logger.error(f'Skipping host "{self.host.id}", its subscription settings cannot be prepared: {exc!r}')
            raise HostConfigPreparationFailed from exc


class HostManager:
    # setup() trusts a stored snapshot of prepared hosts over the DB. Bump the key when a release changes
    # what unchanged hosts prepare to, so NATS installs rebuild instead of serving the old data.
    # v3: the inbound finalmask no longer carries server-only "filter" layers ("state_v2" is taken by PR #1020).
    # v4: a disabled, deleted or unserved xHTTP download host is no longer embedded in its parent.
    # v5: only include host inbounds from assigned or explicitly selected, unarchived sources.
    # v6: native WireGuard listeners expose the tunnel subnet and public server metadata.
    # v7: native XHTTP hosts inherit transport options and revision-bound client encryption.
    STATE_CACHE_KEY = "state_v7"
    KV_BUCKET_NAME = "host_manager_state"

    def __init__(self):
        self._hosts = {}
        self._catalog_lock = Lock()
        self._sources = None
        self._lock = Lock()
        self._nats_enabled = is_nats_enabled()
        self._multi_worker = is_multi_worker()
        self._nc: nats.NATS | None = None
        self._js: JetStreamContext | None = None
        self._kv: KeyValue | None = None
        self._logger = get_logger("host-manager")
        self._add_hosts_impl = (
            self._add_hosts_nats if (self._nats_enabled and self._multi_worker) else self._add_hosts_local
        )
        self._remove_host_impl = (
            self._remove_host_nats if (self._nats_enabled and self._multi_worker) else self._remove_host_local
        )

    async def _snapshot_state(self) -> dict[int, dict]:
        async with self._lock:
            return dict(self._hosts)

    async def _persist_state(self):
        if not self._kv:
            return
        state = await self._snapshot_state()
        # Serialize state to JSON using Pydantic model_dump
        serializable_state = {
            str(host_id): (host_data.model_dump() if isinstance(host_data, SubscriptionInboundData) else host_data)
            for host_id, host_data in state.items()
        }
        state_bytes = json.dumps(serializable_state).encode("utf-8")
        try:
            await self._kv.put(self.STATE_CACHE_KEY, state_bytes)
        except Exception as exc:
            self._logger.warning(f"Failed to persist host state to NATS KV: {exc}")

    async def _load_state_from_cache(self) -> bool:
        if not self._kv:
            return False
        try:
            entry = await self._kv.get(self.STATE_CACHE_KEY)
            if not entry or not entry.value:
                return False
            converted_state = self._decode_cached_hosts(entry.value)
            if converted_state is None:
                return False
            async with self._lock:
                self._hosts = converted_state
            await self._reset_cache()
            return True
        except Exception as exc:
            self._report_cache_error(exc)
            return False

    def _decode_cached_hosts(self, value: bytes) -> dict | None:
        try:
            cached_state = json.loads(value.decode("utf-8"))
        except (json.JSONDecodeError, UnicodeDecodeError):
            self._logger.warning("Failed to decode HostManager state as JSON, ignoring...")
            return None
        converted = {}
        for host_id, data in cached_state.items():
            try:
                key = int(host_id)
                converted[key] = SubscriptionInboundData.model_validate(data) if isinstance(data, dict) else data
            except (ValueError, TypeError):
                self._logger.warning(f"Failed to convert host data for host ID {host_id}: {data}")
        return converted

    def _report_cache_error(self, exc: Exception) -> None:
        if is_kv_miss(exc):
            self._logger.debug("Host manager state cache is empty")
        else:
            self._logger.error(f"Error loading host state from cache: {exc}")

    async def _reload_from_cache(self):
        loaded = await self._load_state_from_cache()
        if loaded:
            self._logger.debug("HostManager state reloaded from JetStream KV cache")

    async def _handle_host_message(self, data: dict):
        """Handle incoming host messages from router."""
        action = data.get("action")
        if action == "remove":
            host_id = data.get("host_id")
            if host_id:
                await self._remove_host_local(host_id)
            else:
                await self._reload_from_cache()
        elif action == "add":
            host_entry = data.get("host")
            if host_entry:
                await self._add_prepared_hosts_local([(host_entry["id"], host_entry["data"])])
            else:
                await self._reload_from_cache()
        else:
            await self._reload_from_cache()

    async def _publish(self, message: dict):
        """Publish host update message via global router."""
        await router.publish(MessageTopic.HOST, message)

    async def setup(self, db: AsyncSession):
        # Register handler with global router
        router.register_handler(MessageTopic.HOST, self._handle_host_message)

        # Initialize NATS if enabled
        if self._nats_enabled:
            self._nc, self._js, self._kv = await setup_nats_kv(self.KV_BUCKET_NAME)

        if await self._load_state_from_cache():
            return

        db_hosts = await get_hosts(db)
        await self.add_hosts(db, db_hosts)

    async def setup_local(self, db: AsyncSession):
        db_hosts = await get_hosts(db)
        await self._add_hosts_local(db, db_hosts)

    async def _reset_cache(self):
        self._sources = None
        await self.get_hosts.cache.clear()
        clear_sub_config_cache()

    async def _prepare_host_entry(
        self, db: AsyncSession, host: BaseHost, inbounds_list: dict
    ) -> tuple[int, SubscriptionInboundData] | None:
        source = _HostSubscriptionPreparation(db, host, self._logger, inbounds_list)
        prepared = await HostConfigPreparation(source).prepare(
            HostRenderCandidate(host.inbound_tag, host.is_disabled), inbounds_list
        )
        return (host.id, prepared.config) if prepared is not None else None

    async def add_host(self, db: AsyncSession, host: BaseHost):
        await self.add_hosts(db, [host])

    async def add_hosts(self, db: AsyncSession, hosts: list[BaseHost]):
        await self._add_hosts_impl(db, hosts)

    async def _add_prepared_hosts_local(self, prepared_hosts: list[tuple[int, SubscriptionInboundData | dict]]):
        async with self._lock:
            for host_id, host_data in prepared_hosts:
                self._hosts.pop(host_id, None)
                # Ensure we store SubscriptionInboundData models, not dicts
                if isinstance(host_data, dict):
                    self._hosts[host_id] = SubscriptionInboundData.model_validate(host_data)
                else:
                    self._hosts[host_id] = host_data
            await self._reset_cache()

    async def ensure_catalog(self, db: AsyncSession) -> None:
        """Check committed source IDs before serving a cached feed, including changes by other workers."""
        sources = await host_sources(db)
        if self._sources == sources:
            return
        async with self._catalog_lock:
            if self._sources == sources:
                return
            hosts = await get_hosts(db)
            inbounds = await host_inbounds(db, sources) if hosts else {}
            prepared, _ = await self._project_batch(db, hosts, inbounds)
            async with self._lock:
                self._hosts = dict(prepared)
                await self._reset_cache()
                self._sources = sources

    async def _prepare_batch(self, db: AsyncSession, hosts: list[BaseHost]) -> tuple[list, list]:
        inbounds = await host_inbounds(db)
        await upsert_inbounds(db, list(inbounds))
        await db.commit()
        return await self._project_batch(db, hosts, inbounds)

    async def _project_batch(self, db, hosts, inbounds) -> tuple[list, list]:
        serialized = [BaseHost.model_validate(host) for host in hosts]
        prepared, removed = [], []
        for host in serialized:
            result = await self._prepare_host_entry(db, host, inbounds)
            if result:
                prepared.append(result)
            else:
                removed.append(host.id)
        return prepared, removed

    async def _store_batch(self, prepared: list, removed: list) -> None:
        await self._add_prepared_hosts_local(prepared)
        async with self._lock:
            for host_id in removed:
                self._hosts.pop(host_id, None)
        await self._persist_state()

    async def _add_hosts_local(self, db: AsyncSession, hosts: list[BaseHost]):
        prepared, removed = await self._prepare_batch(db, hosts)
        await self._store_batch(prepared, removed)

    async def _add_hosts_nats(self, db: AsyncSession, hosts: list[BaseHost]):
        prepared, removed = await self._prepare_batch(db, hosts)
        for host_id, host_data in prepared:
            await self._publish({"action": "add", "host": {"id": host_id, "data": host_data.model_dump()}})
        for host_id in removed:
            await self._publish({"action": "remove", "host_id": host_id})
        # Mirror what listeners receive without waiting for NATS to loop back.
        await self._store_batch(prepared, removed)
        await self._reset_cache()

    async def remove_host(self, id: int):
        await self._remove_host_impl(id)

    async def _remove_host_local(self, id: int):
        async with self._lock:
            self._hosts.pop(id, None)
            await self._reset_cache()
        await self._persist_state()

    async def _remove_host_nats(self, id: int):
        await self._publish({"action": "remove", "host_id": id})
        await self._remove_host_local(id)

    async def get_host(self, id: int) -> dict | None:
        async with self._lock:
            host_data = self._hosts.get(id)
            if host_data is None:
                return None
            # Convert model to dict for API compatibility
            return host_data.model_dump() if isinstance(host_data, SubscriptionInboundData) else host_data

    @cached(ttl=10)
    async def get_hosts(self) -> dict[int, SubscriptionInboundData]:
        async with self._lock:
            # Return hosts sorted by priority (accessing from subscription_data model)
            sorted_hosts = dict(sorted(self._hosts.items(), key=lambda x: x[1].priority))
            return deepcopy(sorted_hosts)


host_manager: HostManager = HostManager()


@on_startup
async def initialize_hosts():
    async with GetDB() as db:
        await host_manager.setup(db)


@on_shutdown
async def shutdown_hosts():
    # Close NATS connection
    if host_manager._nc:
        await host_manager._nc.close()
