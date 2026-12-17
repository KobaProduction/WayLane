"""Drop duplicate notifications when every uvicorn worker observes the same event."""

from __future__ import annotations

import asyncio
import time
from typing import Any

from app.nats import is_nats_enabled
from app.nats.kv_cas import kv_cas_json, kv_get_json
from app.notification_delivery.application import should_emit
from app.notification_delivery.domain import DEDUP_WINDOW_SECONDS, notification_fingerprint as _notification_fingerprint
from app.observability.adapters.logging import get_logger
from config import server_settings

logger = get_logger("Notification")
notification_fingerprint = _notification_fingerprint

_local_claims: dict[str, float] = {}
_local_lock = asyncio.Lock()
_kv = None
_kv_lock = asyncio.Lock()


class _ClaimSlots:
    async def local(self, key: str, now: float) -> bool:
        async with _local_lock:
            _prune_local(now)
            if _local_claims.get(key, 0) > now:
                return False
            _local_claims[key] = now + DEDUP_WINDOW_SECONDS
            return True

    def shared_enabled(self) -> bool:
        return is_nats_enabled()

    async def shared(self, key: str, now: float) -> bool:
        return await _claim_shared(key, now)


class _ClaimAudit:
    def duplicate(self, event_name: str, key: str, *, shared: bool) -> None:
        if shared:
            logger.debug("Skipping duplicate notification %s claimed by another worker (%s)", event_name, key)
        else:
            logger.debug("Skipping duplicate notification %s (%s)", event_name, key)

    def store_unavailable(self, event_name: str, error: Exception) -> None:
        logger.debug("Notification dedup store unavailable for %s: %s", event_name, error)


async def claim_notification_slot(event_name: str, args: tuple[Any, ...], kwargs: dict[str, Any]) -> bool:
    return await should_emit(
        event_name, args, kwargs, workers=server_settings.workers, clock=time.time, slots=_ClaimSlots(), audit=_ClaimAudit()
    )


def _prune_local(now: float) -> None:
    expired = [key for key, expires_at in _local_claims.items() if expires_at <= now]
    for key in expired:
        del _local_claims[key]


async def _get_kv():
    global _kv
    if _kv is not None:
        return _kv
    async with _kv_lock:
        if _kv is not None:
            return _kv
        from app.nats.client import setup_nats_kv
        from config import nats_settings

        _, _, kv = await setup_nats_kv(nats_settings.scheduler_leader_kv_bucket)
        _kv = kv
        return _kv


async def _claim_shared(key: str, now: float) -> bool:
    kv = await _get_kv()
    if kv is None:
        return True
    doc, rev = await kv_get_json(kv, key)
    if doc is not None and float(doc.get("expires_at", 0)) > now:
        return False
    return await kv_cas_json(kv, key, {"expires_at": now + DEDUP_WINDOW_SECONDS}, rev)
