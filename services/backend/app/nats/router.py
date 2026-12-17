import asyncio
import json
from collections.abc import Awaitable, Callable

import nats

from app.nats.client import create_nats_client
from app.nats.message import MessageTopic, NatsMessage
from app.observability.adapters.logging import get_logger
from config import nats_settings, runtime_settings, server_settings

logger = get_logger("nats-router")

_SUBSCRIBE_TIMEOUT = 5.0
_CLOSE_TIMEOUT = 2.0
_RECONNECT_INITIAL = 0.5
_RECONNECT_MAX = 10.0


def _router_enabled() -> bool:
    multi_worker = runtime_settings.role.requires_nats or server_settings.workers > 1
    return nats_settings.enabled and multi_worker


async def _close_client(client: nats.NATS) -> None:
    try:
        async with asyncio.timeout(_CLOSE_TIMEOUT):
            await client.close()
    except Exception as exc:
        logger.warning("NATS router connection could not close cleanly (%s)", type(exc).__name__)


class NatsMessageRouter:
    """Own one supervised worker-sync subscription and a separate lazy publisher."""

    def __init__(self):
        self._nc: nats.NATS | None = None
        self._receiver: nats.NATS | None = None
        self._listener_task: asyncio.Task | None = None
        self._shutdown_task: asyncio.Task | None = None
        self._handlers: dict[MessageTopic, Callable[[dict], Awaitable[None]]] = {}
        self._running = False

    @property
    def listening(self) -> bool:
        """Local listener state, not an HTTP readiness or delivery guarantee."""
        return self._running and self._receiver is not None and self._receiver.is_connected

    def _stopping(self) -> bool:
        return self._shutdown_task is not None and not self._shutdown_task.done()

    async def _get_client(self) -> nats.NATS | None:
        if self._stopping():
            return None
        if self._nc is not None:
            return self._nc
        shutdown = self._shutdown_task
        client = await create_nats_client()
        if client is None:
            return None
        if self._shutdown_task is not shutdown:
            await _close_client(client)
            return None
        if self._nc is not None:
            await _close_client(client)
        else:
            self._nc = client
        return self._nc

    def register_handler(self, topic: MessageTopic, handler: Callable[[dict], Awaitable[None]]):
        """Register a handler function for a specific topic."""
        self._handlers[topic] = handler
        logger.debug("Registered handler for topic: %s", topic.value)

    async def _dispatch(self, raw: bytes) -> None:
        try:
            message = NatsMessage.model_validate(json.loads(raw.decode()))
        except Exception as exc:
            logger.warning("Failed to parse NATS message (%s)", type(exc).__name__)
            return

        handler = self._handlers.get(message.topic)
        if handler is None:
            logger.warning("No handler registered for topic %s", message.topic.value)
            return
        try:
            await handler(message.data)
        except Exception:
            logger.exception("Handler error for topic %s", message.topic.value)

    async def _listen_once(self) -> None:
        client = None
        try:
            async with asyncio.timeout(_SUBSCRIBE_TIMEOUT):
                client = await create_nats_client()
                if client is None:
                    raise ConnectionError("NATS listener connection is unavailable")
                self._receiver = client
                sub = await client.subscribe(nats_settings.worker_sync_subject)
                # A local subscribe handle alone does not mean SUB was sent.
                await client.flush(timeout=_SUBSCRIBE_TIMEOUT)
            self._running = True
            async for msg in sub.messages:
                await self._dispatch(msg.data)
        finally:
            self._running = False
            self._receiver = None
            if client is not None:
                await _close_client(client)

    async def _supervise(self) -> None:
        delay = _RECONNECT_INITIAL
        clock = asyncio.get_running_loop().time
        while True:
            started = clock()
            try:
                await self._listen_once()
            except Exception as exc:
                logger.warning("NATS worker-sync listener unavailable (%s)", type(exc).__name__)
            else:
                logger.warning("NATS worker-sync listener ended; retrying")

            if clock() - started >= _RECONNECT_MAX:
                delay = _RECONNECT_INITIAL
            await asyncio.sleep(delay)
            delay = min(delay * 2, _RECONNECT_MAX)

    async def start(self) -> None:
        """Start the single listener supervisor without implying subscription readiness."""
        if not _router_enabled() or self._stopping():
            return
        if self._listener_task is None or self._listener_task.done():
            self._listener_task = asyncio.create_task(self._supervise())

    async def _stop(self) -> None:
        self._running = False
        listener, self._listener_task = self._listener_task, None
        if listener is not None:
            listener.cancel()
            await asyncio.gather(listener, return_exceptions=True)
        client, self._nc = self._nc, None
        if client is not None:
            await _close_client(client)

    async def stop(self) -> None:
        """Cancel subscriptions/retries and close clients regardless of any one waiter."""
        if self._shutdown_task is None or self._shutdown_task.done():
            self._shutdown_task = asyncio.create_task(self._stop())
        await asyncio.shield(self._shutdown_task)

    async def publish(self, topic: MessageTopic, data: dict):
        """Publish a message to NATS."""
        if not _router_enabled():
            return

        client = await self._get_client()
        if not client:
            return

        try:
            message = NatsMessage(topic=topic, data=data)
            await client.publish(nats_settings.worker_sync_subject, message.model_dump_json().encode())
        except Exception as exc:
            logger.warning(f"Failed to publish NATS message: {exc}")


# Global router instance
router = NatsMessageRouter()
