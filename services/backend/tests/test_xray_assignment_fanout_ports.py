"""Maintain target fencing, exact receipts and fan-out without framework dependencies."""

from datetime import UTC, datetime
from uuid import UUID

import pytest

from app.xray_assignment_fanout.application import queue_assigned_xray
from app.xray_assignment_fanout.domain import AssignedRuntime, AssignmentFence, QueuedAssignment

NOW = datetime(2026, 12, 17, tzinfo=UTC)
RECEIPT = UUID("cb58a3d8-ae5a-4a19-b12a-54b901e86d4e")


class _Fanout:
    def __init__(self, rows, *, available=True, revision=2, lose=None, invalid=False):
        self.rows, self.available, self.revision = rows, available, revision
        self.lose, self.invalid = lose, invalid
        self.calls = []

    async def lock_assignments(self, target):
        self.calls.append(("lock", target))
        return self.rows

    async def target_available(self, node):
        self.calls.append(("availability", node))
        return self.available

    async def lock_revision(self):
        self.calls.append("revision")
        return self.revision

    async def validated_public_config(self):
        self.calls.append("validate")
        if self.invalid:
            raise ValueError("Invalid managed reference")
        return {"inbounds": []}

    async def queue(self, runtime, next_state, *, public_config, write_config):
        self.calls.append((runtime.node, next_state, public_config, write_config))
        return runtime.node != self.lose

    async def record_receipt(self, node, generation, identifier):
        self.calls.append(("receipt", node, generation, identifier))

    async def rollback(self):
        self.calls.append("rollback")

    async def commit(self):
        self.calls.append("commit")


async def _dispatch(store, *, restart=False, live=False, target=None, receipt=None):
    return await queue_assigned_xray(
        store, lambda: NOW, restart_only=restart, live_update=live, target=target, receipt_id=receipt,
    )


@pytest.mark.asyncio
async def test_generic_fanout_reconfigures_established_runtime_and_never_implicitly_starts_stopped_nodes():
    store = _Fanout([
        AssignedRuntime("first", 3, "running", 2),
        AssignedRuntime("second", 9, "error", 8),
        AssignedRuntime("third", 2, "stopped", 1),
        AssignedRuntime("fourth", 8, "running", 0),
        AssignedRuntime("stopping", 10, "pending", 9, "stop"),
    ])
    assert await _dispatch(store, live=True, receipt=RECEIPT) == 3
    assert store.calls == [
        ("lock", None), "validate",
        ("first", QueuedAssignment(4, "reconfigure", NOW), {"inbounds": []}, True),
        ("second", QueuedAssignment(10, "deploy", NOW), {"inbounds": []}, True),
        ("fourth", QueuedAssignment(9, "deploy", NOW), {"inbounds": []}, True),
        "commit",
    ]


@pytest.mark.asyncio
async def test_restart_reuses_previous_snapshot_without_loading_public_or_managed_document():
    store = _Fanout([AssignedRuntime("one", 4, "running", 4)])
    assert await _dispatch(store, restart=True, live=True) == 1
    assert store.calls == [("lock", None), ("one", QueuedAssignment(5, "restart", NOW), None, False), "commit"]


@pytest.mark.parametrize(
    ("count", "error"),
    [(0, None), (256, None), (257, "Too many Nodes are assigned")],
)
@pytest.mark.asyncio
async def test_cap_remains_before_stopped_filter_and_noop_skips_validation_and_commit(count, error):
    store = _Fanout([AssignedRuntime(str(i), 4, "stopped", 4) for i in range(count)])
    if error:
        with pytest.raises(ValueError, match=error):
            await _dispatch(store)
    else:
        assert await _dispatch(store) == 0
    assert store.calls == [("lock", None)]


@pytest.mark.parametrize(
    ("rows", "available", "revision", "expected"),
    [
        ([], True, 2, []),
        ([AssignedRuntime("other", 7, "running", 7)], True, 2, []),
        ([AssignedRuntime("one", 6, "running", 6)], True, 2, []),
        ([AssignedRuntime("one", 7, "running", 7)], False, 2, [("availability", "one")]),
        ([AssignedRuntime("one", 7, "running", 7)], True, 3, [("availability", "one"), "revision"]),
    ],
)
@pytest.mark.asyncio
async def test_target_exact_node_generation_availability_and_locked_revision_order(rows, available, revision, expected):
    store = _Fanout(rows, available=available, revision=revision)
    with pytest.raises(ValueError, match="The assigned server or saved configuration has changed"):
        await _dispatch(store, target=AssignmentFence("one", 7, 2), receipt=RECEIPT)
    assert store.calls == [("lock", "one"), *expected]


@pytest.mark.asyncio
async def test_target_receipt_is_after_exact_cas_and_before_single_commit():
    store = _Fanout([AssignedRuntime("one", 6, "running", 6)])
    assert await _dispatch(store, target=AssignmentFence("one", 6, 2), receipt=RECEIPT) == 1
    assert store.calls == [
        ("lock", "one"), ("availability", "one"), "revision", "validate",
        ("one", QueuedAssignment(7, "deploy", NOW), {"inbounds": []}, True),
        ("receipt", "one", 7, RECEIPT), "commit",
    ]


@pytest.mark.asyncio
async def test_lost_cas_rolls_back_without_receipt_or_commit():
    store = _Fanout([AssignedRuntime("one", 6, "running", 6)], lose="one")
    with pytest.raises(ValueError, match="Node generation changed while saving the Core profile"):
        await _dispatch(store, target=AssignmentFence("one", 6, 2), receipt=RECEIPT)
    assert store.calls[-2:] == [("one", QueuedAssignment(7, "deploy", NOW), {"inbounds": []}, True), "rollback"]


@pytest.mark.asyncio
async def test_bad_managed_resource_stops_all_generic_writes():
    store = _Fanout([AssignedRuntime("one", 4, "running", 4)], invalid=True)
    with pytest.raises(ValueError, match="Invalid managed reference"):
        await _dispatch(store)
    assert store.calls == [("lock", None), "validate"]
