from asyncio import Lock
from copy import deepcopy
from typing import ClassVar

from app import on_shutdown, on_startup
from app.core.abstract_core import AbstractCore
from app.core.wireguard import WireGuardConfig
from app.core.xray import XRayConfig
from app.db import GetDB
from app.db.crud.core import get_core_config_by_id, get_core_configs
from app.db.models import CoreConfig, CoreType
from app.models.core import CoreListQuery
from app.nats import is_multi_worker, is_nats_enabled
from app.nats.message import MessageTopic
from app.nats.router import router
from app.utils.logger import get_logger


class CoreManager:
    CORE_CLASSES: ClassVar[dict] = {
        CoreType.xray: XRayConfig,
        CoreType.wg: WireGuardConfig,
    }

    def __init__(self):
        self._cores: dict[int, AbstractCore] = {}
        self._lock = Lock()
        # Hold through the primary read and installation so an older concurrent
        # refresh cannot finish last and regress the worker's projection.
        self._projection_lock = Lock()
        self._inbounds: list[str] = []
        self._inbounds_by_tag = {}
        self._publish_updates = is_nats_enabled() and is_multi_worker()
        self._logger = get_logger("core-manager")

    @staticmethod
    def _core_payload_from_db(db_core_config: CoreConfig) -> dict:
        return {
            "id": db_core_config.id,
            "type": db_core_config.type,
            "config": db_core_config.config,
            "exclude_inbound_tags": list(db_core_config.exclude_inbound_tags or []),
            "fallbacks_inbound_tags": list(db_core_config.fallbacks_inbound_tags or []),
        }

    @classmethod
    def _normalize_type(cls, type: CoreType | None) -> CoreType:
        if not type:
            return CoreType.xray
        return type

    def _get_core_class(self, type: CoreType | None):
        return self.CORE_CLASSES[self._normalize_type(type)]

    def validate_core(
        self,
        config: dict,
        exclude_inbounds: set[str] | None = None,
        fallbacks_inbounds: set[str] | None = None,
        type: CoreType | None = None,
    ):
        exclude_inbounds = exclude_inbounds or set()
        fallbacks_inbounds = fallbacks_inbounds or set()
        core_class = self._get_core_class(type)
        return core_class(config, exclude_inbounds.copy(), fallbacks_inbounds.copy())

    def _validated_row(self, row: CoreConfig) -> AbstractCore | None:
        try:
            return self.validate_core(row.config, row.exclude_inbound_tags, row.fallbacks_inbound_tags, row.type)
        except Exception as exc:
            # A broken stored document is not a usable projection. Never log its contents.
            self._logger.error("Skipping broken core id=%s type=%s (%s)", row.id, row.type, type(exc).__name__)
            return None

    def _rebuild_inbounds_locked(self) -> None:
        self._inbounds_by_tag = {
            tag: inbound for core in self._cores.values() for tag, inbound in core.inbounds_by_tag.items()
        }
        self._inbounds = list(self._inbounds_by_tag)

    async def _replace_from_db(self, db) -> None:
        rows, _ = await get_core_configs(db, CoreListQuery())
        cores = {}
        for row in rows:
            core = self._validated_row(row)
            if core is not None:
                cores[row.id] = core
        async with self._lock:
            self._cores = cores
            self._rebuild_inbounds_locked()

    async def initialize(self, db) -> None:
        router.register_handler(MessageTopic.CORE, self._handle_core_message)
        async with self._projection_lock:
            # Persisted JetStream snapshots are unordered across workers and
            # cannot establish current Core revision or identity at startup.
            await self._replace_from_db(db)

    async def _refresh_core(self, core_id: int) -> CoreConfig | None:
        # Use a new primary-database session, not the originating command's
        # identity map or transaction snapshot. Missing IDs are authoritative.
        async with self._projection_lock, GetDB() as db:
            row = await get_core_config_by_id(db, core_id)
            core = self._validated_row(row) if row is not None else None
            async with self._lock:
                if core is None:
                    self._cores.pop(core_id, None)
                else:
                    self._cores[core_id] = core
                self._rebuild_inbounds_locked()
            return row

    @staticmethod
    def _message_core_id(data: dict) -> int | None:
        action = data.get("action")
        payload = data.get("core")
        if action == "update" and isinstance(payload, dict):
            value = payload.get("id")
        elif action == "remove":
            value = data.get("core_id")
        else:
            return None
        if isinstance(value, str) and len(value) <= 19 and value.isascii() and value.isdecimal():
            value = int(value)
        if type(value) is int and 0 < value < 2**63:
            return value
        return None

    async def _handle_core_message(self, data: dict) -> None:
        """NATS payloads carry invalidation hints, never authoritative configurations."""
        core_id = self._message_core_id(data)
        try:
            if core_id is not None:
                await self._refresh_core(core_id)
            else:
                # The old envelope permits a hint without an ID.
                async with self._projection_lock, GetDB() as db:
                    await self._replace_from_db(db)
        except Exception as exc:
            self._logger.warning("Core invalidation reload failed (%s)", type(exc).__name__)

    async def _refresh_and_publish(self, core_id: int) -> None:
        try:
            row = await self._refresh_core(core_id)
        except Exception as exc:
            # The command already committed. Leave the last observed state
            # untouched and never fall back to a delayed payload or snapshot.
            self._logger.warning("Core id=%s reload after commit failed (%s)", core_id, type(exc).__name__)
            return
        if not self._publish_updates:
            return
        # Keep the existing update/remove envelope during rolling upgrades.
        message = {"action": "remove", "core_id": core_id} if row is None else {
            "action": "update", "core": self._core_payload_from_db(row),
        }
        try:
            await router.publish(MessageTopic.CORE, message)
        except Exception as exc:
            self._logger.warning("Core invalidation publish failed (%s)", type(exc).__name__)

    async def update_core(self, db_core_config: CoreConfig, core_config: AbstractCore | None = None) -> None:
        # Keep the caller-facing signature; the validated object may describe
        # an earlier commit, so only its owning row's ID is a usable hint.
        await self._refresh_and_publish(db_core_config.id)

    async def remove_core(self, core_id: int) -> None:
        await self._refresh_and_publish(core_id)

    async def get_core(self, core_id: int) -> AbstractCore | None:
        async with self._lock:
            core = self._cores.get(core_id, None)

            if not core:
                core = self._cores.get(1)

            return core

    async def get_cores(self, core_ids: list[int] | set[int] | None = None) -> dict[int, AbstractCore]:
        async with self._lock:
            if core_ids is None:
                return {core_id: deepcopy(core) for core_id, core in self._cores.items()}
            return {core_id: deepcopy(core) for core_id, core in self._cores.items() if core_id in core_ids}

    async def get_inbounds(self) -> list[str]:
        async with self._lock:
            return list(self._inbounds)

    async def get_inbounds_by_tag(self) -> dict:
        async with self._lock:
            return deepcopy(self._inbounds_by_tag)

    async def get_inbound_by_tag(self, tag) -> dict:
        async with self._lock:
            inbound = self._inbounds_by_tag.get(tag, None)
            if not inbound:
                return None
            return deepcopy(inbound)


core_manager = CoreManager()


@on_startup
async def init_core_manager():
    async with GetDB() as db:
        await core_manager.initialize(db)


@on_shutdown
async def shutdown_core_manager():
    """The shared router owns the message connection; CoreManager owns no connection."""
