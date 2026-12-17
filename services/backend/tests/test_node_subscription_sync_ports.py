"""Check opt-in, exact action selection, transaction ownership and bounded CAS."""

import asyncio
from unittest.mock import call, create_autospec

import pytest

from app.node_subscription_sync.application import enqueue_changes
from app.node_subscription_sync.domain import ReconcileConflict, Target
from app.node_subscription_sync.ports import ReconcileStore


@pytest.mark.parametrize(("status", "action", "applied", "expected"), [
    ("pending", "deploy", 3, "deploy"),
    ("pending", "update", 3, "update"),
    ("pending", "restart", 3, "restart"),
    ("pending", "reconfigure", 3, "reconfigure"),
    ("running", "deploy", 3, "reconfigure"),
    ("pending", "reconfigure", 0, "deploy"),
])
def test_action_selection_preserves_pending_explicit_actions(status, action, applied, expected):
    target = Target("node", 4, applied, status, action)
    assert target.next_action() == expected
    assert target.generation == 4


def test_no_binding_fast_path_never_begins_or_touches_a_node():
    async def run():
        store = create_autospec(ReconcileStore, instance=True)
        store.has_bindings.return_value = False
        assert await enqueue_changes(store, commit=True, max_targets=256) == 0
        assert store.mock_calls == [call.has_bindings()]

    asyncio.run(run())


def test_no_eligible_target_never_writes_or_commits():
    async def run():
        store = create_autospec(ReconcileStore, instance=True)
        store.has_bindings.return_value = True
        store.lock_targets.return_value = []
        assert await enqueue_changes(store, commit=True, max_targets=256) == 0
        assert store.mock_calls == [call.has_bindings(), call.begin(), call.lock_targets(257)]

    asyncio.run(run())


def test_overflow_fails_before_queueing_any_target():
    async def run():
        store = create_autospec(ReconcileStore, instance=True)
        store.has_bindings.return_value = True
        store.lock_targets.return_value = [Target(str(n), 2, 1, "running", "deploy") for n in range(3)]
        with pytest.raises(ReconcileConflict, match="Too many Nodes"):
            await enqueue_changes(store, commit=False, max_targets=2)
        assert store.mock_calls == [call.has_bindings(), call.lock_targets(3)]

    asyncio.run(run())


@pytest.mark.parametrize("owns_transaction", [False, True])
def test_one_queue_per_target_and_only_owner_commits(owns_transaction):
    async def run():
        store = create_autospec(ReconcileStore, instance=True)
        store.has_bindings.return_value = True
        first = Target("first", 4, 3, "pending", "update")
        second = Target("second", 7, 6, "running", "deploy")
        store.lock_targets.return_value = [first, second]
        store.compare_and_enqueue.return_value = True
        assert await enqueue_changes(store, commit=owns_transaction, max_targets=3) == 2
        outer = [call.begin()] if owns_transaction else []
        finish = [call.commit()] if owns_transaction else []
        assert store.mock_calls == [
            call.has_bindings(), *outer, call.lock_targets(4),
            call.compare_and_enqueue(first, "update"), call.compare_and_enqueue(second, "reconfigure"), *finish,
        ]

    asyncio.run(run())


def test_second_cas_failure_rolls_back_first_even_in_caller_transaction():
    async def run():
        store = create_autospec(ReconcileStore, instance=True)
        store.has_bindings.return_value = True
        first = Target("first", 4, 3, "pending", "update")
        second = Target("second", 7, 6, "running", "deploy")
        store.lock_targets.return_value = [first, second]
        store.compare_and_enqueue.side_effect = [True, False]
        with pytest.raises(ReconcileConflict, match="Concurrent subscription reconcile"):
            await enqueue_changes(store, commit=False, max_targets=3)
        assert store.mock_calls == [
            call.has_bindings(), call.lock_targets(4),
            call.compare_and_enqueue(first, "update"), call.compare_and_enqueue(second, "reconfigure"),
            call.rollback(),
        ]

    asyncio.run(run())
