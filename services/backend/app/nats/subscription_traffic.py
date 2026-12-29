"""Coalesced, post-commit traffic signals. Only owner IDs cross worker boundaries."""

import asyncio
from collections import defaultdict
from contextlib import contextmanager
from uuid import uuid4

from app.nats.message import MessageTopic
from app.nats.router import router
from app.observability.adapters.logging import get_logger

logger = get_logger("subscription-traffic")
_origin = uuid4().hex
_listeners: dict[int | None, set[asyncio.Event]] = defaultdict(set)


@contextmanager
def subscribe(owner: int | None):
    """None watches all owners. Ownerless subscriptions only wake global readers."""
    signal = asyncio.Event()
    _listeners[owner].add(signal)
    try:
        yield signal
    finally:
        _listeners[owner].discard(signal)
        if not _listeners[owner]:
            del _listeners[owner]


def _notify(owners: set[int | None]) -> None:
    for key in owners | {None}:
        for signal in _listeners.get(key, ()):
            signal.set()


async def receive_traffic(data: dict) -> None:
    if data.get("origin") == _origin:
        return
    owners = data.get("owners")
    if isinstance(owners, list) and owners and all(x is None or type(x) is int for x in owners):
        _notify(set(owners))


async def traffic_committed(owners: set[int | None]) -> None:
    if not owners:
        return
    _notify(owners)
    payload = {"origin": _origin, "owners": list(owners)}
    try:
        async with asyncio.timeout(1):
            await router.publish(MessageTopic.SUBSCRIPTION_TRAFFIC, payload)
    except Exception as exc:
        logger.warning("Traffic notification unavailable (%s)", type(exc).__name__)
