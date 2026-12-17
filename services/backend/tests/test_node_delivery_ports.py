from unittest.mock import AsyncMock, Mock, call

import pytest

from app.subscription.application.node_delivery import dispatch_committed_batch, reconcile_current
from app.subscription.domain.node_delivery import admission_signature
from app.subscription.ports.node_delivery import ReconcileGateway, ReconcileMetrics


def test_subscription_signature_keeps_uuid_and_canonical_payload_without_unrelated_fields():
    left = admission_signature("subscription-fixture", {"b": 2, "a": 1}, {"z", "a"})
    right = admission_signature("subscription-fixture", {"a": 1, "b": 2}, {"a", "z"})
    assert left == right == ("subscription-fixture", b'{"a": 1, "b": 2}', ("a", "z"))
    assert admission_signature("subscription-fixture", None, ()) == ("subscription-fixture", b"{}", ())


@pytest.mark.asyncio
@pytest.mark.parametrize(("size", "foreground"), [(0, False), (0, True), (2, False), (2, True)])
async def test_batch_dispatch_never_schedules_and_awaits_the_same_commit(size, foreground):
    inline, background = AsyncMock(return_value=1), Mock()
    await dispatch_committed_batch(
        has_members=bool(size), await_dispatch=foreground, inline=inline, background=background,
    )
    assert inline.await_count == int(bool(size) and foreground)
    assert background.call_count == int(bool(size) and not foreground)


@pytest.mark.asyncio
@pytest.mark.parametrize("targets", [0, 3])
async def test_reconcile_emits_targets_only_after_repository_returns(targets):
    gateway, metrics = Mock(spec=ReconcileGateway), Mock(spec=ReconcileMetrics)
    trace = Mock()
    trace.attach_mock(gateway, "gateway")
    trace.attach_mock(metrics, "metrics")
    gateway.enqueue_current.return_value = targets
    metrics.elapsed_clock.side_effect = [2.0, 2.125]
    assert await reconcile_current(gateway, metrics) == targets
    assert trace.mock_calls == [
        call.metrics.elapsed_clock(), call.gateway.enqueue_current(), call.metrics.elapsed_clock(),
        call.metrics.completed(targets, 125),
    ]


@pytest.mark.asyncio
async def test_reconcile_failure_never_claims_a_successful_dispatch():
    gateway, metrics = Mock(spec=ReconcileGateway), Mock(spec=ReconcileMetrics)
    gateway.enqueue_current.side_effect = RuntimeError("fixture desired-state write failure")
    metrics.elapsed_clock.side_effect = [2.0, 2.125]
    with pytest.raises(RuntimeError, match="fixture desired-state write failure"):
        await reconcile_current(gateway, metrics)
    metrics.failed.assert_called_once_with(125)
    metrics.completed.assert_not_called()
