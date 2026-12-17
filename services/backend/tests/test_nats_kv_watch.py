"""Defensive replay/retention contracts for the NATS adapter, with no external service."""

import asyncio
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from nats.js.api import DeliverPolicy
from nats.js.kv import KV_MARKER_REASON, KV_OP

from app.nats import kv_cleanup
from app.nats.kv_watch import KvWatcher


def _message(key, revision, pending, headers=None):
    return SimpleNamespace(
        subject="$KV.test." + key,
        headers=headers,
        metadata=SimpleNamespace(
            sequence=SimpleNamespace(stream=revision),
            num_pending=pending,
            timestamp=datetime.now(UTC),
        ),
    )


def _watch_fixture(*messages, **watch_options):
    snapshot = SimpleNamespace(
        _consumer="pull-1",
        consumer_info=AsyncMock(return_value=SimpleNamespace(num_pending=len(messages))),
        fetch=AsyncMock(return_value=list(messages)),
        unsubscribe=AsyncMock(),
    )
    live = SimpleNamespace(_consumer="push-1", unsubscribe=AsyncMock())
    js = SimpleNamespace(
        _nc=SimpleNamespace(is_connected=True, stats={"reconnects": 0}),
        stream_info=AsyncMock(return_value=SimpleNamespace(state=SimpleNamespace(last_seq=12))),
        pull_subscribe=AsyncMock(return_value=snapshot),
        subscribe=AsyncMock(return_value=live),
        delete_consumer=AsyncMock(),
    )
    kv = SimpleNamespace(_js=js, _stream="KV_test", _pre="$KV.test.", _name="test")
    watcher = KvWatcher(kv, ">", False, 30, watch_options.get("snapshot_only", False), None)
    return watcher, js, snapshot, live


async def test_live_watch_fences_replay_even_when_last_snapshot_entry_is_filtered():
    watcher, js, snapshot, live = _watch_fixture(
        _message("active", 10, 1),
        _message("unknown-marker", 17, 0, {KV_MARKER_REASON: "FutureMarker"}),
    )
    try:
        assert (await anext(watcher)).revision == 10
        assert await anext(watcher) is None
        snapshot.unsubscribe.assert_awaited_once()
        js.delete_consumer.assert_awaited_once_with("KV_test", "pull-1")
        options = js.subscribe.await_args.kwargs
        assert options["deliver_policy"] is DeliverPolicy.BY_START_SEQUENCE
        assert options["config"].opt_start_seq == 18

        await options["cb"](_message("deleted", 18, 0, {KV_OP: "DEL"}))
        assert (await anext(watcher)).operation == "DEL"
        js._nc.stats["reconnects"] += 1
        with pytest.raises(RuntimeError, match="connection changed during live"):
            await anext(watcher)
    finally:
        await watcher.stop()
    live.unsubscribe.assert_awaited_once()
    assert js.delete_consumer.await_args.args == ("KV_test", "push-1")


async def test_interrupted_pull_snapshot_is_stopped_without_exposing_completion():
    watcher, js, snapshot, _ = _watch_fixture(_message("active", 10, 0), snapshot_only=True)

    async def stalled_fetch(*_args, **_kwargs):
        js._nc.stats["reconnects"] += 1
        raise TimeoutError

    snapshot.fetch.side_effect = stalled_fetch
    try:
        with pytest.raises(RuntimeError, match="connection changed during KV snapshot"):
            await anext(watcher)
    finally:
        await watcher.stop()
    snapshot.unsubscribe.assert_awaited_once()
    js.delete_consumer.assert_awaited_once_with("KV_test", "pull-1")
    js.subscribe.assert_not_awaited()


async def test_cancelled_snapshot_reader_closes_ephemeral_consumer():
    watcher, js, snapshot, _ = _watch_fixture(_message("active", 10, 0), snapshot_only=True)
    fetching = asyncio.Event()

    async def wait_for_cancellation(*_args, **_kwargs):
        fetching.set()
        await asyncio.Future()

    snapshot.fetch.side_effect = wait_for_cancellation
    reader = asyncio.create_task(anext(watcher))
    async with asyncio.timeout(2):
        await fetching.wait()
    reader.cancel()
    with pytest.raises(asyncio.CancelledError):
        await reader
    snapshot.unsubscribe.assert_awaited_once()
    js.delete_consumer.assert_awaited_once_with("KV_test", "pull-1")
    js.subscribe.assert_not_awaited()


def _deleted(key, revision, operation="DEL"):
    return SimpleNamespace(key=key, revision=revision, operation=operation,
                           created=datetime.now(UTC) - timedelta(minutes=10))


class _FiniteSnapshot:
    def __init__(self, entries):
        self.entries = iter(entries)
        self.stopped = False

    def __aiter__(self):
        return self

    async def __anext__(self):
        try:
            return next(self.entries)
        except StopIteration:
            raise StopAsyncIteration from None

    async def stop(self):
        self.stopped = True


async def test_compaction_fences_prefix_and_per_key_purges_to_snapshot_revisions(monkeypatch):
    snapshot = _FiniteSnapshot([
        _deleted("queue.a.expired", 2),
        _deleted("queue.a.live", 4, operation=None),
        _deleted("queue.a.later-expired", 6),
        None,
    ])
    js = SimpleNamespace(
        key_value=AsyncMock(return_value=object()), purge_stream=AsyncMock(),
    )
    watch = AsyncMock(return_value=snapshot)
    monkeypatch.setattr(kv_cleanup, "watch_kv", watch)
    assert await kv_cleanup.compact_deleted_keys(js, "queue") == 2
    assert snapshot.stopped
    assert [(call.kwargs["subject"], call.kwargs["seq"]) for call in js.purge_stream.await_args_list] == [
        ("$KV.queue.queue.a.*", 3),
        ("$KV.queue.queue.a.later-expired", 7),
    ]


@pytest.mark.parametrize("entries", [
    [_deleted("queue.a.expired", 3), _deleted("queue.a.out-of-order", 2), None],
    [_deleted("queue.a.expired", 3)],
])
async def test_compaction_never_purges_after_unordered_or_incomplete_snapshot(monkeypatch, entries):
    snapshot = _FiniteSnapshot(entries)
    monkeypatch.setattr(kv_cleanup, "watch_kv", AsyncMock(return_value=snapshot))
    js = SimpleNamespace(key_value=AsyncMock(return_value=object()), purge_stream=AsyncMock())
    with pytest.raises(RuntimeError, match="node-sync compaction snapshot"):
        await kv_cleanup.compact_deleted_keys(js, "queue")
    assert snapshot.stopped
    js.purge_stream.assert_not_awaited()
