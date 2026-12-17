"""Local fake-port checks for the supervised worker-sync transport."""

import asyncio
from types import SimpleNamespace

import pytest

from app.nats import router as implementation
from app.nats.message import MessageTopic, NatsMessage


class Port:
    def __init__(self, *, subscribe_error=False, flush_error=False, block_subscribe=False, block_flush=False):
        self.subscribe_error = subscribe_error
        self.flush_error = flush_error
        self.subscribe_requested = asyncio.Event()
        self.flush_requested = asyncio.Event()
        self.allow_subscribe = asyncio.Event()
        self.allow_flush = asyncio.Event()
        self.closed = asyncio.Event()
        self.close_calls = 0
        self.subscribed = []
        self.published = []
        self.queue = asyncio.Queue()
        self.is_connected = True
        if not block_subscribe:
            self.allow_subscribe.set()
        if not block_flush:
            self.allow_flush.set()

    async def subscribe(self, subject):
        self.subscribed.append(subject)
        self.subscribe_requested.set()
        await self.allow_subscribe.wait()
        if self.subscribe_error:
            raise ConnectionError("synthetic subscription failure")
        return SimpleNamespace(messages=self.messages())

    async def flush(self, *, timeout):
        assert timeout > 0
        self.flush_requested.set()
        await self.allow_flush.wait()
        if self.flush_error:
            raise TimeoutError("synthetic flush failure")

    async def publish(self, subject, payload):
        self.published.append((subject, NatsMessage.model_validate_json(payload)))

    async def messages(self):
        while True:
            item = await self.queue.get()
            if isinstance(item, Exception):
                raise item
            if item is None:
                return
            yield SimpleNamespace(data=item)

    async def close(self):
        self.close_calls += 1
        self.is_connected = False
        self.closed.set()


async def wait(event):
    await asyncio.wait_for(event.wait(), timeout=1)


@pytest.fixture
def local_router(monkeypatch):
    monkeypatch.setattr(implementation, "_router_enabled", lambda: True)
    monkeypatch.setattr(implementation, "_RECONNECT_INITIAL", 0.001)
    monkeypatch.setattr(implementation, "_RECONNECT_MAX", 0.004)
    return implementation.NatsMessageRouter()


@pytest.mark.asyncio
async def test_worker_listener_recovers_connect_subscribe_and_flush_without_false_readiness(
    local_router, monkeypatch,
):
    bad_subscribe = Port(subscribe_error=True)
    bad_flush = Port(flush_error=True)
    connected = Port(block_flush=True)
    sequence = iter((ConnectionError("synthetic connect failure"), bad_subscribe, bad_flush, connected))
    attempts = []

    async def connect():
        next_ = next(sequence)
        attempts.append(next_)
        assert not local_router.listening and not local_router._running
        if isinstance(next_, Exception):
            raise next_
        return next_

    received = asyncio.Queue()
    local_router.register_handler(MessageTopic.SETTING, received.put)
    monkeypatch.setattr(implementation, "create_nats_client", connect)
    try:
        await asyncio.gather(local_router.start(), local_router.start())
        await wait(connected.flush_requested)
        assert not local_router.listening and not local_router._running
        assert bad_subscribe.close_calls == bad_flush.close_calls == 1
        await local_router.start()
        assert len(attempts) == 4 and len(connected.subscribed) == 1

        connected.allow_flush.set()
        await connected.queue.put(b"not a message")
        await connected.queue.put(NatsMessage(topic=MessageTopic.SETTING, data={"action": "refresh"}).model_dump_json().encode())
        assert await asyncio.wait_for(received.get(), timeout=1) == {"action": "refresh"}
        assert local_router.listening
        connected.is_connected = False
        assert not local_router.listening
    finally:
        await local_router.stop()
    assert connected.close_calls == 1 and not local_router._running
    assert local_router._receiver is None and local_router._listener_task is None


@pytest.mark.asyncio
async def test_listener_loss_reconnects_without_closing_independent_publisher(local_router, monkeypatch):
    old_receiver, publisher, new_receiver = Port(), Port(), Port()
    sequence = iter((old_receiver, publisher, new_receiver))

    async def connect():
        return next(sequence)

    monkeypatch.setattr(implementation, "create_nats_client", connect)
    subject = implementation.nats_settings.worker_sync_subject
    try:
        await local_router.start()
        await wait(old_receiver.flush_requested)
        await local_router.publish(MessageTopic.HOST, {"action": "before"})
        await old_receiver.queue.put(ConnectionError("synthetic stream loss"))
        await wait(new_receiver.flush_requested)
        await local_router.publish(MessageTopic.HOST, {"action": "after"})

        assert old_receiver.close_calls == 1 and not old_receiver.is_connected
        assert publisher.close_calls == new_receiver.close_calls == 0
        assert [(name, msg.data) for name, msg in publisher.published] == [
            (subject, {"action": "before"}), (subject, {"action": "after"}),
        ]
        assert old_receiver.subscribed == new_receiver.subscribed == [subject]
    finally:
        await local_router.stop()
    assert publisher.close_calls == old_receiver.close_calls == new_receiver.close_calls == 1


@pytest.mark.asyncio
async def test_stop_cancels_pending_subscribe_and_supports_clean_next_lifespan(local_router, monkeypatch):
    blocked, next_receiver = Port(block_subscribe=True), Port()
    sequence = iter((blocked, next_receiver))

    async def connect():
        return next(sequence)

    monkeypatch.setattr(implementation, "create_nats_client", connect)
    try:
        await local_router.start()
        await wait(blocked.subscribe_requested)
        assert not local_router.listening
        await asyncio.gather(local_router.stop(), local_router.stop())
        assert blocked.close_calls == 1
        assert local_router._listener_task is None and not local_router._running
        assert not next_receiver.subscribe_requested.is_set()

        await local_router.start()
        await wait(next_receiver.flush_requested)
        assert local_router.listening
    finally:
        await local_router.stop()
    assert next_receiver.close_calls == 1


@pytest.mark.asyncio
async def test_subscribe_deadline_closes_attempt_and_retries_with_a_fresh_port(local_router, monkeypatch):
    timed_out, fresh = Port(block_subscribe=True), Port()
    sequence = iter((timed_out, fresh))

    async def connect():
        return next(sequence)

    monkeypatch.setattr(implementation, "_SUBSCRIBE_TIMEOUT", 0.02)
    monkeypatch.setattr(implementation, "create_nats_client", connect)
    try:
        await local_router.start()
        await wait(timed_out.subscribe_requested)
        assert not local_router.listening
        await wait(fresh.flush_requested)
        assert timed_out.close_calls == 1 and local_router.listening
    finally:
        await local_router.stop()
    assert fresh.close_calls == 1


@pytest.mark.asyncio
async def test_cancelled_stop_waiter_does_not_interrupt_owned_cleanup(local_router, monkeypatch):
    stop_entered = asyncio.Event()
    release = asyncio.Event()
    port = Port()
    close = port.close

    async def slow_close():
        stop_entered.set()
        await release.wait()
        await close()

    async def connect():
        return port

    port.close = slow_close
    monkeypatch.setattr(implementation, "create_nats_client", connect)
    await local_router.start()
    await wait(port.flush_requested)
    waiter = asyncio.create_task(local_router.stop())
    try:
        await wait(stop_entered)
        waiter.cancel()
        with pytest.raises(asyncio.CancelledError):
            await waiter
        assert not local_router.listening
    finally:
        release.set()
        await local_router.stop()
    assert port.close_calls == 1 and local_router._listener_task is None


@pytest.mark.asyncio
async def test_late_publisher_is_closed_instead_of_surviving_stop(local_router, monkeypatch):
    opened = asyncio.Event()
    release = asyncio.Event()
    port = Port()

    async def create_delayed_publisher():
        opened.set()
        await release.wait()
        return port

    monkeypatch.setattr(implementation, "create_nats_client", create_delayed_publisher)
    publish = asyncio.create_task(local_router.publish(MessageTopic.HOST, {"action": "late"}))
    try:
        await wait(opened)
        await local_router.stop()
    finally:
        release.set()
        await publish
    assert port.close_calls == 1 and not port.published
    assert local_router._nc is None


@pytest.mark.asyncio
async def test_retry_backoff_is_capped_and_cancellable_without_running_sleep(monkeypatch):
    router = implementation.NatsMessageRouter()
    await_times = []

    async def offline():
        raise ConnectionError("synthetic unavailable listener")

    async def sleep(delay):
        await_times.append(delay)
        if len(await_times) == 8:
            raise asyncio.CancelledError

    get_loop = asyncio.get_running_loop
    monkeypatch.setattr(router, "_listen_once", offline)
    monkeypatch.setattr(implementation, "asyncio", SimpleNamespace(get_running_loop=get_loop, sleep=sleep))
    with pytest.raises(asyncio.CancelledError):
        await router._supervise()
    assert await_times == [0.5, 1, 2, 4, 8, 10, 10, 10]
    assert not router.listening and not router._running


@pytest.mark.asyncio
async def test_disabled_role_does_not_connect(monkeypatch):
    router = implementation.NatsMessageRouter()

    async def connect():
        pytest.fail("A disabled NATS router must not construct a client")

    monkeypatch.setattr(implementation, "_router_enabled", lambda: False)
    monkeypatch.setattr(implementation, "create_nats_client", connect)
    await router.start()
    await router.publish(MessageTopic.HOST, {})
    await router.stop()
    assert not router.listening and router._listener_task is None
