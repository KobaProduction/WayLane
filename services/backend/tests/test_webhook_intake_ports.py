from unittest.mock import Mock, call

import pytest

from app.notification_delivery.application import collect_due_webhooks
from app.notification_delivery.domain import WebhookEnvelope
from app.notification_delivery.ports import WebhookIntake


@pytest.mark.asyncio
async def test_intake_acks_bad_or_exhausted_defers_future_and_keeps_due_reservation():
    intake = Mock(spec=WebhookIntake)
    clock = Mock(return_value=10.0)
    trace = Mock()
    trace.attach_mock(intake, "intake")
    trace.attach_mock(clock, "clock")
    due = WebhookEnvelope({"id": "due"}, 10.0, 0, None)
    intake.reserve.side_effect = ("bad", "exhausted", "future", "due", None)
    intake.decode.side_effect = (None, WebhookEnvelope({}, 0.0, 3, None), WebhookEnvelope({}, 18.0, 1, None), due)

    result = await collect_due_webhooks(intake, max_reads=8, attempts=3, clock=clock)

    assert result.exhausted and result.ready == [("due", due)]
    assert trace.mock_calls == [
        call.intake.reserve(),
        call.intake.decode("bad"),
        call.intake.ack("bad", malformed=True),
        call.intake.reserve(),
        call.intake.decode("exhausted"),
        call.intake.ack("exhausted"),
        call.intake.reserve(),
        call.intake.decode("future"),
        call.clock(),
        call.intake.release("future", delay=8),
        call.intake.reserve(),
        call.intake.decode("due"),
        call.clock(),
        call.intake.reserve(),
    ]


@pytest.mark.asyncio
async def test_intake_counts_every_reservation_against_read_budget_without_declaring_empty_queue():
    intake = Mock(spec=WebhookIntake)
    clock = Mock()
    intake.reserve.side_effect = ("first", "second", "beyond-limit")
    intake.decode.return_value = None

    result = await collect_due_webhooks(intake, max_reads=2, attempts=3, clock=clock)

    assert not result.exhausted and result.ready == []
    assert intake.reserve.await_count == 2
    assert intake.ack.await_args_list == [call("first", malformed=True), call("second", malformed=True)]
    clock.assert_not_called()


@pytest.mark.asyncio
async def test_unexpected_decode_error_is_not_acknowledged_by_the_intake_policy():
    intake = Mock(spec=WebhookIntake)
    intake.reserve.return_value = "reserved"
    intake.decode.side_effect = RuntimeError("fixture storage error")

    with pytest.raises(RuntimeError, match="fixture storage error"):
        await collect_due_webhooks(intake, max_reads=1, attempts=3, clock=Mock())
    intake.ack.assert_not_called()
    intake.release.assert_not_called()
