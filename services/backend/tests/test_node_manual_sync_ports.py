"""Offline contracts for authorized, manual managed-Xray subscription refresh."""

from dataclasses import replace
from datetime import UTC, datetime, timedelta
from unittest.mock import call, create_autospec

import pytest

from app.node_subscription_sync.application import enqueue_changes, queue_manual_sync, read_manual_sync
from app.node_subscription_sync.domain import (
    MANUAL_SYNC_ACTION,
    ManualSnapshot,
    ManualSyncConfirmationRequired,
    ManualSyncConflict,
    ManualSyncRequest,
    Target,
)
from app.node_subscription_sync.ports import ManualSyncStore, ReconcileStore
from app.xray_resources.domain import RefreshCandidate, refresh_generation

NOW = datetime(2030, 1, 1, tzinfo=UTC)
NODE = "00000000-0000-0000-0000-000000000001"
READY = ManualSnapshot(
    source_core_id=None, generation=7, applied_generation=7, runtime_status="running", action="reconfigure",
    reported_at=NOW, last_seen_at=NOW, approved=True, supported=True, managed=True, configured=True,
    lifecycle_active=False,
)


@pytest.mark.asyncio
async def test_manual_sync_requires_confirmation_before_any_store_access():
    store = create_autospec(ManualSyncStore, instance=True)
    with pytest.raises(ManualSyncConfirmationRequired):
        await queue_manual_sync(store, NODE, ManualSyncRequest(7, None, False), NOW)
    assert store.mock_calls == []


@pytest.mark.asyncio
async def test_queue_reuses_exact_nullable_source_and_reports_only_new_queued_generation():
    store = create_autospec(ManualSyncStore, instance=True)
    store.current.return_value = READY
    store.queue.return_value = True
    receipt = await queue_manual_sync(store, NODE, ManualSyncRequest(7, None, True), NOW)
    assert receipt == {"node_uuid": NODE, "engine": "xray", "source_core_id": None, "generation": 8, "status": "queued"}
    assert store.mock_calls == [call.current(NODE, lock=True), call.queue(NODE, 7, NOW), call.commit()]


@pytest.mark.asyncio
@pytest.mark.parametrize("submitted", [(6, None), (7, 42)])
async def test_wrong_generation_or_source_is_rejected_without_queueing(submitted):
    store = create_autospec(ManualSyncStore, instance=True)
    store.current.return_value = READY
    with pytest.raises(ManualSyncConflict, match="generation and Xray source"):
        await queue_manual_sync(store, NODE, ManualSyncRequest(*submitted, True), NOW)
    assert store.mock_calls == [call.current(NODE, lock=True), call.rollback()]


@pytest.mark.asyncio
async def test_failed_compare_and_swap_rolls_back_without_acknowledgement():
    store = create_autospec(ManualSyncStore, instance=True)
    store.current.return_value = replace(READY, source_core_id=41)
    store.queue.return_value = False
    with pytest.raises(ManualSyncConflict, match="state changed"):
        await queue_manual_sync(store, NODE, ManualSyncRequest(7, 41, True), NOW)
    assert store.mock_calls == [call.current(NODE, lock=True), call.queue(NODE, 7, NOW), call.rollback()]


@pytest.mark.asyncio
@pytest.mark.parametrize(("changes", "status", "reason"), [
    ({"approved": False}, "unavailable", "node_not_approved"),
    ({"supported": False}, "unsupported", "capability_missing"),
    ({"managed": False}, "unsupported", "no_managed_inbounds"),
    ({"last_seen_at": NOW - timedelta(seconds=91)}, "unavailable", "node_offline"),
    ({"lifecycle_active": True}, "unavailable", "node_busy"),
    ({"configured": False}, "unavailable", "not_configured"),
    ({"applied_generation": 6}, "unavailable", "runtime_unsettled"),
    ({"runtime_status": "pending"}, "unavailable", "runtime_unsettled"),
    ({"runtime_status": "pending", "action": MANUAL_SYNC_ACTION, "applied_generation": 6}, "pending", None),
])
async def test_readiness_and_write_share_requirements(changes, status, reason):
    store = create_autospec(ManualSyncStore, instance=True)
    store.current.return_value = replace(READY, **changes)
    readiness = await read_manual_sync(store, NODE, NOW)
    assert (readiness["status"], readiness.get("reason")) == (status, reason)
    assert store.mock_calls == [call.current(NODE)]
    with pytest.raises(ManualSyncConflict, match="not ready"):
        await queue_manual_sync(store, NODE, ManualSyncRequest(7, None, True), NOW)
    assert store.mock_calls == [call.current(NODE), call.current(NODE, lock=True), call.rollback()]


@pytest.mark.asyncio
async def test_only_actual_current_running_result_can_be_called_applied():
    store = create_autospec(ManualSyncStore, instance=True)
    ready = replace(READY, action=MANUAL_SYNC_ACTION)
    for snapshot, state in (
        (replace(ready, runtime_status="pending", applied_generation=6), "pending"),
        (replace(ready, runtime_status="error", applied_generation=6), "failed"),
        (replace(ready, runtime_status="requires_restart", applied_generation=6), "failed"),
        (replace(ready, runtime_status="error", applied_generation=6, reported_at=None), "unavailable"),
        (replace(ready, reported_at=None), "unavailable"),
        (ready, "applied"),
    ):
        store.current.return_value = snapshot
        assert (await read_manual_sync(store, NODE, NOW))["status"] == state
    store.queue.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize("runtime", ["pending", "error", "requires_restart", "running"])
async def test_automatic_work_does_not_replace_an_unsettled_manual_generation(runtime):
    manual = Target(NODE, 8, 7, runtime, MANUAL_SYNC_ACTION)
    other = Target("other", 3, 3, "running", "reconfigure")
    store = create_autospec(ReconcileStore, instance=True)
    store.has_bindings.return_value = True
    store.lock_targets.return_value = [manual, other]
    store.compare_and_enqueue.return_value = True
    assert await enqueue_changes(store, commit=True, max_targets=3) == 1
    store.compare_and_enqueue.assert_awaited_once_with(other, "reconfigure")
    store.defer_blocked.assert_awaited_once_with([NODE])
    assert manual.explicit_runtime_pending()
    assert refresh_generation(RefreshCandidate(8, True, runtime, MANUAL_SYNC_ACTION, manual_sync_blocked=True)) is None
    assert refresh_generation(RefreshCandidate(8, True, "running", MANUAL_SYNC_ACTION)) == 9


@pytest.mark.asyncio
async def test_automatic_work_commits_deferral_even_when_manual_is_the_only_target():
    pending = Target(NODE, 8, 7, "pending", MANUAL_SYNC_ACTION)
    store = create_autospec(ReconcileStore, instance=True)
    store.has_bindings.return_value = True
    store.lock_targets.return_value = [pending]
    assert await enqueue_changes(store, commit=True, max_targets=3) == 0
    assert store.mock_calls == [
        call.has_bindings(), call.begin(), call.lock_targets(4), call.defer_blocked([NODE]), call.commit(),
    ]
