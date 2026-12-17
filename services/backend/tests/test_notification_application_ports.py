"""Use actual delivery rules with fake framework-free ports, no external notification."""

from unittest.mock import AsyncMock, Mock

import pytest

from app.notification_delivery.application import dispatch_webhooks, should_emit
from app.notification_delivery.domain import WebhookEnvelope, WebhookRetryPolicy, notification_fingerprint


@pytest.mark.asyncio
async def test_single_worker_bypasses_clock_and_shared_store_exception_fails_open():
    slots = Mock()
    slots.local = AsyncMock(return_value=True)
    slots.shared_enabled.return_value = True
    slots.shared = AsyncMock(side_effect=RuntimeError("test store unavailable"))
    audit = Mock()
    clock = Mock(return_value=4.0)
    args = (None, False, "first", "ignored")
    kwargs = {"other": "ignored"}
    assert await should_emit("event", args, kwargs, workers=1, clock=clock, slots=slots, audit=audit)
    clock.assert_not_called()
    slots.local.assert_not_called()
    slots.shared_enabled.assert_not_called()
    assert await should_emit("event", args, kwargs, workers=2, clock=clock, slots=slots, audit=audit)
    key = notification_fingerprint("event", ("first",), {})
    slots.local.assert_awaited_once_with(key, 4)
    slots.shared.assert_awaited_once_with(key, 4)
    audit.store_unavailable.assert_called_once()


@pytest.mark.asyncio
async def test_delivery_persists_checkpoint_before_send_then_retries_only_failed_destinations():
    events = []
    good = "local-success"
    bad = "local-retry"
    reservation = Mock()
    dispatch = Mock(now=Mock(return_value=10.0))
    reservation.ack = AsyncMock()

    async def prepare(envelope):
        assert envelope.pending_webhooks == sorted([good, bad])
        events.append("prepare")
        return True

    async def send(destination, payloads):
        assert events[0] == "prepare" and payloads == [{"marker": 1}]
        events.append(destination)
        return destination == good

    async def retry(envelope, delay):
        assert set(events) == {"prepare", good, bad}
        assert envelope.pending_webhooks == [bad] and envelope.tries == 2 and envelope.send_at == 12
        assert delay == 2
        events.append("retry")

    dispatch.send = AsyncMock(side_effect=send)
    reservation.prepare = AsyncMock(side_effect=prepare)
    reservation.retry = AsyncMock(side_effect=retry)
    await dispatch_webhooks(
        [(reservation, WebhookEnvelope({"marker": 1}, 8, 1, [good, bad, "removed"]))],
        [good, bad], WebhookRetryPolicy(2, 4), dispatch, concurrency=2,
    )
    assert events[0] == "prepare" and events[-1] == "retry"
    reservation.ack.assert_not_called()


@pytest.mark.asyncio
async def test_capacity_deferral_never_sends_or_acks():
    reservation = AsyncMock()
    reservation.prepare.return_value = False
    dispatch = Mock(now=Mock(return_value=1.0))
    dispatch.send = AsyncMock()
    await dispatch_webhooks(
        [(reservation, WebhookEnvelope({}, 0, 0, None))],
        ["local"], WebhookRetryPolicy(1, 2), dispatch, concurrency=1,
    )
    reservation.release.assert_awaited_once_with(delay=1)
    reservation.ack.assert_not_called()
    reservation.retry.assert_not_called()
    dispatch.capacity_deferred.assert_called_once()
    dispatch.send.assert_not_called()
