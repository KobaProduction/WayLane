"""Post-commit invalidations. Progress frames contain only node, engine, generation and a fixed stage."""

import asyncio
from contextlib import contextmanager
from uuid import UUID, uuid4

from app.nats.message import MessageTopic
from app.nats.router import router
from app.observability.adapters.logging import get_logger

logger = get_logger("node-presence")
_origin = uuid4().hex
_listeners: set[Subscription] = set()


class Subscription:
    def __init__(self, node: str | None, channel: str = "presence"):
        self.channel = channel
        self.include_assignments = False
        self.assignments_changed = False
        self.node = node
        self.pending: set[str] = set()
        self.ready = asyncio.Event()
        self.reset = False

    def notify_assignment(self, node: str):
        if self.include_assignments and (not self.node or node == self.node):
            self.assignments_changed = True
            self.ready.set()

    def notify(self, node: str):
        if self.node and self.node != node:
            return
        if len(self.pending) >= 512:
            self.reset = True
        elif not self.reset:
            self.pending.add(node)
        self.ready.set()

    async def changes(self, timeout: float) -> set[str] | None:
        if not self.ready.is_set() and timeout > 0:
            try:
                await asyncio.wait_for(self.ready.wait(), timeout)
            except TimeoutError:
                pass
        result = None if self.reset else self.pending
        self.pending = set()
        self.reset = False
        self.ready.clear()
        return result


@contextmanager
def subscribe(node: str | None, channel: str = "presence"):
    subscription = Subscription(node, channel)
    _listeners.add(subscription)
    try:
        yield subscription
    finally:
        _listeners.discard(subscription)


def _notify(node: str, channel: str):
    for listener in _listeners:
        if listener.channel == channel:
            listener.notify(node)
        elif channel == "assignments":
            listener.notify_assignment(node)


async def receive_presence(data: dict):
    if data.get("origin") == _origin:
        return
    node = str(UUID(str(data["node_uuid"])))
    if data.get("channel") == "progress":
        _deliver_progress(node, data.get("progress"))
    else:
        _notify(node, data.get("channel", "presence"))


async def registration_changed(node: str):
    await notify_node(node, "presence")


async def notify_node(node: str, channel: str):
    _notify(node, channel)
    data = {"origin": _origin, "node_uuid": node}
    if channel != "presence":
        data["channel"] = channel
    await _publish(data)


async def _publish(data):
    try:
        async with asyncio.timeout(1):
            await router.publish(MessageTopic.NODE_PRESENCE, data)
    except Exception as exc:
        logger.warning("Node status notification unavailable (%s)", type(exc).__name__)


_progress: dict[str, set[asyncio.Queue]] = {}


@contextmanager
def follow_progress(node: str):
    queue = asyncio.Queue(maxsize=32)
    listeners = _progress.setdefault(node, set())
    listeners.add(queue)
    try:
        yield queue
    finally:
        listeners.discard(queue)
        if not listeners:
            del _progress[node]


def _deliver_progress(node: str, progress) -> bool:
    if not isinstance(progress, dict) or set(progress) != {"engine", "generation", "stage"}:
        return False
    if progress["engine"] not in ("xray", "blazecore") or progress["stage"] not in (
        "stopping", "pulling", "verifying", "starting", "checking", "restarting", "checking_state", "changed",
    ):
        return False
    if type(progress["generation"]) is not int or not 0 < progress["generation"] <= 2147483647:
        return False
    for listener in _progress.get(node, ()):
        if listener.full():
            listener.get_nowait()
        listener.put_nowait(progress)
    return True


async def core_progress(node: str, engine: str, generation: int, stage: str):
    progress = {"engine": engine, "generation": generation, "stage": stage}
    if stage == "changed":
        await notify_node(node, "assignments")
    if _deliver_progress(node, progress):
        await _publish({"origin": _origin, "node_uuid": node, "channel": "progress", "progress": progress})
