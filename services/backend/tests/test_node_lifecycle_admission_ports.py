"""Exact eligibility, timeout and generation rules for operator admission."""

import asyncio
from datetime import UTC, datetime, timedelta
from unittest.mock import Mock, call, create_autospec

import pytest

from app.node_lifecycle.application import QueueOperation
from app.node_lifecycle.domain import Conflict, Current, InvalidOperation, Node, Pending, Request
from app.node_lifecycle.ports import Operations

NOW = datetime(2026, 12, 17, tzinfo=UTC)
CAPABILITIES = ("node.release.v1", "node.reconnect.v1")


def fixture(*, seen=NOW):
    store = create_autospec(Operations, instance=True)
    store.lock_node.return_value = Node(True, CAPABILITIES, seen)
    store.has_repository.return_value = True
    store.lock_operation.return_value = None
    generate = Mock(return_value="operation")
    service = QueueOperation(store, lambda: NOW, generate, lambda image: image.split("@")[0], "official")
    return store, service, generate


@pytest.mark.parametrize(("lag", "accepted"), [(90, True), (90.000001, False)])
def test_heartbeat_exact_boundary_and_naive_db_timestamp(lag, accepted):
    async def run():
        store, service, generate = fixture(seen=(NOW - timedelta(seconds=lag)).replace(tzinfo=None))
        request = Request("n", "update", 0, "official@digest")
        if not accepted:
            with pytest.raises(Conflict, match="heartbeat is not fresh"):
                await service.run(request)
            store.lock_operation.assert_not_awaited()
            store.write_and_commit.assert_not_awaited()
            generate.assert_not_called()
            return
        response = await service.run(request)
        assert response["status"] == "pending" and response["generation"] == 1
        store.has_repository.assert_not_awaited()
        store.write_and_commit.assert_awaited_once_with(
            "n", Pending("operation", 1, "update", "official@digest", NOW), exists=False,
        )

    asyncio.run(run())


def test_unconfigured_custom_registry_and_invalid_reconnect_leave_no_writes():
    async def run():
        store, service, generate = fixture()
        store.has_repository.return_value = False
        with pytest.raises(InvalidOperation, match="Reconnect must not replace"):
            await service.run(Request("n", "reconnect", 0, "custom@digest"))
        assert not store.mock_calls
        with pytest.raises(InvalidOperation, match="registry is not configured"):
            await service.run(Request("n", "update", 0, "custom@digest"))
        assert store.mock_calls == [call.lock_node("n"), call.has_repository("n", "custom")]
        generate.assert_not_called()

    asyncio.run(run())


def test_expiry_boundary_and_exact_new_generation_commit():
    async def run():
        store, service, _ = fixture()
        request = Request("n", "reconnect", 2, None)
        store.lock_operation.return_value = Current(2, "running", NOW - timedelta(minutes=10))
        with pytest.raises(Conflict, match="Another Node lifecycle"):
            await service.run(request)
        store.expire.assert_not_awaited()
        store.write_and_commit.assert_not_awaited()
        store.reset_mock()
        store.lock_operation.return_value = Current(2, "running", NOW - timedelta(minutes=10, microseconds=1))
        assert (await service.run(request))["generation"] == 3
        assert store.mock_calls == [
            call.lock_node("n"), call.lock_operation("n"), call.expire("n", NOW),
            call.write_and_commit("n", Pending("operation", 3, "reconnect", None, NOW), exists=True),
        ]

    asyncio.run(run())


def test_stale_generation_cannot_commit_even_if_active_operation_expired():
    async def run():
        store, service, generate = fixture()
        store.lock_operation.return_value = Current(6, "pending", NOW - timedelta(minutes=11))
        with pytest.raises(Conflict, match="generation changed"):
            await service.run(Request("n", "reconnect", 2, None))
        store.expire.assert_awaited_once_with("n", NOW)
        store.write_and_commit.assert_not_awaited()
        generate.assert_not_called()

    asyncio.run(run())
