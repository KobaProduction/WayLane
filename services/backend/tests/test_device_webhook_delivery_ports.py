import asyncio
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest

from app.device_webhook_delivery.application import DeviceDelivery, enqueue_device_event
from app.device_webhook_delivery.domain import (
    AttemptClaim,
    AttemptCompletion,
    ClaimedAttempt,
    DeliverySettings,
    SendOutcome,
)

_NOW = datetime(2026, 12, 17, tzinfo=UTC)
_SETTINGS = DeliverySettings(True, "https://fixture.invalid")


class Observer:
    def __init__(self):
        self.events = []

    def completed(self, event, attempt, outcome):
        self.events.append(("completed", event, attempt, outcome))

    def exhausted_on_recovery(self, count):
        self.events.append(("exhausted", count))

    def failed_worker(self, event, exc):
        self.events.append(("worker-failed", event, type(exc).__name__))

    def batch(self, selected, delivered):
        self.events.append(("batch", selected, delivered))

    def requeued(self, identifier):
        self.events.append(("requeued", identifier))


class Store:
    def __init__(self, observer):
        self.events = observer.events
        self.claim_attempt = ClaimedAttempt({"id": "test"}, 1)
        self.finish_updated = True
        self.exhausted = 1

    @asynccontextmanager
    async def transaction(self):
        self.events.append("enter")
        try:
            yield self
        finally:
            self.events.append("exit")

    async def claim(self, candidate):
        self.events.append(("claim/durable" if self.claim_attempt else "claim/not-eligible", candidate))
        return self.claim_attempt

    async def finish(self, claim, outcome):
        self.events.append(("finish", claim, outcome))
        return self.finish_updated

    async def exhaust_expired(self, now):
        self.events.append(("recover", now))
        return self.exhausted

    async def commit(self):
        self.events.append("commit")

    async def due_events(self, now, limit):
        self.events.append(("due", now, limit))
        return ["one", "two", "three", "four", "five"]

    async def pending_events(self, limit):
        self.events.append(("pending", limit))
        return ["one", "two"]

    async def requeue(self, identifier):
        self.events.append(("requeue/cas", identifier))
        return True

    async def find_subscription_uuid(self, identifier):
        self.events.append(("find", identifier))
        return identifier

    async def add_pending(self, event):
        self.events.append(("pending/staged", event))


def service(store, observer, settings=_SETTINGS):
    async def read_settings():
        observer.events.append("settings")
        return settings

    return DeviceDelivery(store, read_settings, lambda: _NOW, lambda: "lease", observer)


@pytest.mark.asyncio
@pytest.mark.parametrize(("enabled", "secret", "selected"), [
    (False, True, False), (True, False, False), (True, True, False), (True, True, True),
])
async def test_attempt_has_no_network_before_committed_claim_or_after_denied_guard(enabled, secret, selected):
    observer = Observer()
    store = Store(observer)
    if not selected:
        store.claim_attempt = None
    configured = DeliverySettings(enabled, _SETTINGS.url)
    # A worker whose token was superseded must return false without a success log.
    store.finish_updated = False

    async def send(payload, config):
        observer.events.append(("send", payload, config))
        return SendOutcome(True, None)

    assert await service(store, observer, configured).deliver("test", True, signing_ready=secret, send=send) is False
    claim = AttemptClaim("test", "lease", _NOW, _NOW + timedelta(seconds=15), True)
    prefix = ["enter", "settings"]
    if not enabled or not secret:
        assert observer.events == [*prefix, "exit"]
    elif not selected:
        assert observer.events == [*prefix, ("claim/not-eligible", claim), "exit"]
    else:
        settled = AttemptCompletion("delivered", None, None, _NOW)
        assert observer.events == [
            *prefix, ("claim/durable", claim), "exit", ("send", {"id": "test"}, configured), ("finish", claim, settled),
        ]


@pytest.mark.asyncio
@pytest.mark.parametrize(("attempt", "expected"), [
    (2, AttemptCompletion("failed", "HTTP_503", _NOW + timedelta(seconds=60), None)),
    (10, AttemptCompletion("exhausted", "HTTP_503", None, None)),
])
async def test_retry_or_exhaustion_is_logged_after_fenced_finalization(attempt, expected):
    observer = Observer()
    store = Store(observer)
    store.claim_attempt = ClaimedAttempt({"id": "test"}, attempt)

    async def send(_body, _config):
        return SendOutcome(False, "HTTP_503")

    assert not await service(store, observer).deliver("test", False, signing_ready=True, send=send)
    claim = AttemptClaim("test", "lease", _NOW, _NOW + timedelta(seconds=15), False)
    assert observer.events[-2:] == [("finish", claim, expected), ("completed", "test", attempt, expected)]


@pytest.mark.asyncio
async def test_due_recovery_precedes_disabled_guard_and_success_batch_is_bounded():
    observer = Observer()
    store = Store(observer)
    in_flight = most = 0

    async def delivery(identifier):
        nonlocal in_flight, most
        in_flight += 1
        most = max(most, in_flight)
        await asyncio.sleep(0)
        in_flight -= 1
        if identifier == "two":
            raise RuntimeError("test-only failure")
        return True

    disabled = await service(store, observer, DeliverySettings(False, None)).retry_due(200, delivery)
    assert disabled == {"selected": 0, "delivered": 0, "failed": 0} and most == 0
    assert observer.events == ["enter", ("recover", _NOW), "commit", ("exhausted", 1), "settings", "exit"]

    observer.events.clear()
    active = await service(store, observer).retry_due(200, delivery)
    assert active == {"selected": 5, "delivered": 4, "failed": 1} and most == 4
    assert observer.events == [
        "enter", ("recover", _NOW), "commit", ("exhausted", 1), "settings", ("due", _NOW, 100),
        "exit", ("worker-failed", "two", "RuntimeError"), ("batch", 5, 4),
    ]


@pytest.mark.asyncio
async def test_manual_retry_keeps_oldest_first_and_enqueues_without_committing_the_callers_uow():
    observer = Observer()
    store = Store(observer)

    async def delivery(identifier):
        observer.events.append(("manual", identifier))
        return identifier == "one"

    assert await service(store, observer).retry_pending(0, delivery) == {"selected": 2, "delivered": 1, "failed": 1}
    assert observer.events == ["enter", ("pending", 1), "exit", ("manual", "one"), ("manual", "two")]
    assert await service(store, observer).requeue_exhausted("spent")
    assert observer.events[-2:] == [("requeue/cas", "spent"), ("requeued", "spent")]

    async def enabled():
        return True

    observer.events.clear()
    subscription = uuid4()
    assert await enqueue_device_event(
        store, "device.added", subscription, "private-fixture-hwid", None,
        enabled=enabled, new_id=lambda: "test", clock=lambda: _NOW,
    ) == "test"
    assert observer.events[0] == ("find", subscription)
    staged = observer.events[1][1]
    assert staged.hwid == "private-fixture-hwid"
    assert staged.payload == {
        "id": "test", "type": "device.added", "subscription_uuid": str(subscription),
        "details": {}, "occurred_at": _NOW.isoformat(),
    }
    assert len(observer.events) == 2
