"""Isolate lifecycle expiry/reconnect effects and non-reactivating Xray TLS refresh."""

from datetime import UTC, datetime, timedelta

import pytest

from app.node_lifecycle.application import complete_authenticated_reconnect, expire_abandoned
from app.node_lifecycle.domain import ExpiryCandidate
from app.xray_resources.application import queue_runtime_refresh
from app.xray_resources.domain import RefreshCandidate

NOW = datetime(2030, 1, 1, tzinfo=UTC)
CUTOFF = NOW - timedelta(minutes=10)
NODE = "synthetic-node"


class Lifecycle:
    def __init__(self, candidate=None, *, cas_succeeds=True):
        self.candidate = candidate
        self.cas_succeeds = cas_succeeds
        self.events = []

    async def expiry_candidate(self, node):
        self.events.append(("read", node))
        return self.candidate

    async def expire_if_stale(self, node, change):
        self.events.append(("expire", node, change.cutoff, change.values()))
        return self.cas_succeeds

    async def finish_reconnect(self, node, change):
        self.events.append(("reconnect", node, change.expected(), change.values()))

    async def commit(self):
        self.events.append("commit")


def forbidden_clock():
    pytest.fail("A known no-op must not reach the clock")


@pytest.mark.asyncio
@pytest.mark.parametrize("candidate", [None, ExpiryCandidate("succeeded", CUTOFF - timedelta(days=1))])
async def test_no_lifecycle_write_for_missing_or_terminal_operation(candidate):
    state = Lifecycle(candidate)
    assert not await expire_abandoned(state, NODE, forbidden_clock)
    assert state.events == [("read", NODE)]


@pytest.mark.asyncio
@pytest.mark.parametrize("started", [CUTOFF, CUTOFF.replace(tzinfo=None), NOW])
async def test_freshness_boundary_is_strict_without_writes(started):
    state = Lifecycle(ExpiryCandidate("running", started))
    assert not await expire_abandoned(state, NODE, lambda: NOW)
    assert state.events == [("read", NODE)]


@pytest.mark.asyncio
@pytest.mark.parametrize("changed", [True, False])
async def test_expiry_keeps_timeout_payload_and_commits_only_on_matched_cas(changed):
    past = (CUTOFF - timedelta(microseconds=1)).replace(tzinfo=None)
    state = Lifecycle(ExpiryCandidate("queued", past), cas_succeeds=changed)
    assert await expire_abandoned(state, NODE, lambda: NOW) is changed
    expected_events = [("read", NODE), ("expire", NODE, CUTOFF, {
        "status": "failed", "phase": "expired", "progress": 100,
        "error_code": "node_report_timeout", "updated_at": NOW,
    })]
    assert state.events == expected_events + (["commit"] if changed else [])


@pytest.mark.asyncio
async def test_reconnect_is_only_running_reconnect_phase_and_keeps_commit_contract():
    state = Lifecycle()
    reported_at = NOW + timedelta(microseconds=1)
    times = iter((NOW, reported_at))
    await complete_authenticated_reconnect(state, NODE, lambda: next(times))
    assert state.events == [
        ("reconnect", NODE, ("reconnect", "running", "reconnecting"), {
            "status": "succeeded", "phase": "completed", "progress": 100,
            "updated_at": NOW, "reported_at": reported_at,
        }),
        "commit",
    ]


class Xray:
    def __init__(self, candidate, failure=None):
        self.candidate = candidate
        self.failure = failure
        self.events = []

    async def refresh_candidate(self, node):
        self.events.append(("read", node))
        return self.candidate

    async def queue_refresh(self, node, current, change):
        assert current == self.candidate
        self.events.append(("queue", node, change.values()))
        if self.failure:
            raise self.failure
        return True


@pytest.mark.asyncio
@pytest.mark.parametrize("candidate", [None, RefreshCandidate(2, False, "running"), RefreshCandidate(2, True, "stopped")])
async def test_refresh_never_queues_missing_unconfigured_or_stopped_node(candidate):
    state = Xray(candidate)
    assert not await queue_runtime_refresh(state, NODE, forbidden_clock)
    assert state.events == [("read", NODE)]


@pytest.mark.asyncio
@pytest.mark.parametrize("status", ["running", "pending", "error"])
async def test_refresh_changes_only_generation_and_runtime_request_fields(status):
    state = Xray(RefreshCandidate(2, True, status))
    assert await queue_runtime_refresh(state, NODE, lambda: NOW)
    assert state.events == [
        ("read", NODE),
        ("queue", NODE, {
            "generation": 3, "action": "reconfigure",
            "runtime_status": "pending", "last_error": None, "updated_at": NOW,
        }),
    ]


@pytest.mark.asyncio
async def test_refresh_leaves_write_failure_and_rollback_to_the_caller():
    state = Xray(RefreshCandidate(2, True, "running"), RuntimeError("local storage failure"))
    with pytest.raises(RuntimeError, match="local storage failure"):
        await queue_runtime_refresh(state, NODE, lambda: NOW)
    assert [event[0] for event in state.events] == ["read", "queue"]
