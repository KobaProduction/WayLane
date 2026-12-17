"""Bounded KV snapshots followed by ordered live updates."""

from __future__ import annotations

import asyncio
import contextlib

from nats.js.api import AckPolicy, ConsumerConfig, DeliverPolicy
from nats.js.kv import KV_DEL, KV_MARKER_REASON, KV_OP, KV_PURGE, KeyValue

_IGNORE_ENTRY = object()


def _entry_operation(headers):
    if not headers:
        return None
    operation = headers.get(KV_OP)
    if operation is not None or KV_MARKER_REASON not in headers:
        return operation
    return {"MaxAge": KV_PURGE, "Purge": KV_PURGE, "Remove": KV_DEL}.get(headers[KV_MARKER_REASON], _IGNORE_ENTRY)


def _require_same_connection(nc, reconnects, phase: str) -> None:
    if not nc.is_connected or nc.stats["reconnects"] != reconnects:
        raise RuntimeError(f"NATS connection changed during {phase}")


async def watch_kv(
    kv, pattern: str, *, ignore_deletes=False, inactive_threshold=30, snapshot_only=False, start_revision=None
):
    if not isinstance(kv, KeyValue):
        return await kv.watch(
            pattern, ignore_deletes=ignore_deletes, meta_only=True, inactive_threshold=inactive_threshold
        )
    return KvWatcher(kv, pattern, ignore_deletes, inactive_threshold, snapshot_only, start_revision)


class KvWatcher:
    """Pull snapshots in batches so slow readers cannot overflow subscriptions.

    A live ordered subscription resumes after the snapshot's last revision.
    Snapshot consumers are deleted immediately, including on cancellation.
    """

    BATCH_SIZE = 256

    def __init__(self, kv, pattern, ignore_deletes, inactive_threshold, snapshot_only, start_revision):
        self._kv = kv
        self._pattern = pattern
        self._ignore_deletes = ignore_deletes
        self._inactive_threshold = inactive_threshold
        self._snapshot_only = snapshot_only
        self._start_revision = start_revision
        # The KV API does not expose a bounded snapshot operation. Keep its
        # underlying JetStream connection and subject access in this adapter.
        self._js = kv._js
        self._stream = kv._stream
        self._subject = kv._pre + pattern
        self._snapshot = None
        self._live = None
        self._updates = asyncio.Queue(maxsize=self.BATCH_SIZE)
        self._iterator = self._iterate()

    def __aiter__(self):
        return self

    async def __anext__(self):
        return await self._iterator.__anext__()

    def _entry(self, msg):
        operation = _entry_operation(msg.headers)
        if operation is _IGNORE_ENTRY or (self._ignore_deletes and operation in (KV_DEL, KV_PURGE)):
            return None
        meta = msg.metadata
        return KeyValue.Entry(
            bucket=self._kv._name,
            key=msg.subject[len(self._kv._pre) :],
            value=b"",
            revision=meta.sequence.stream,
            delta=meta.num_pending,
            created=meta.timestamp,
            operation=operation,
        )

    async def _close_subscription(self, subscription):
        if subscription is not None:
            with contextlib.suppress(Exception):
                await subscription.unsubscribe()
            with contextlib.suppress(Exception):
                await self._js.delete_consumer(self._stream, subscription._consumer)

    def _snapshot_config(self) -> ConsumerConfig:
        policy = DeliverPolicy.BY_START_SEQUENCE if self._start_revision is not None else DeliverPolicy.LAST_PER_SUBJECT
        return ConsumerConfig(
            deliver_policy=policy,
            opt_start_seq=self._start_revision,
            ack_policy=AckPolicy.NONE,
            headers_only=True,
            inactive_threshold=max(self._inactive_threshold, 60),
        )

    async def _start_snapshot(self) -> None:
        self._snapshot = await self._js.pull_subscribe(
            self._subject,
            stream=self._stream,
            config=self._snapshot_config(),
            pending_msgs_limit=self.BATCH_SIZE * 2,
            pending_bytes_limit=1024 * 1024,
        )

    async def _snapshot_batch(self, pending: int):
        try:
            return await self._snapshot.fetch(min(self.BATCH_SIZE, pending), timeout=5)
        except TimeoutError:
            return []

    async def _snapshot_messages(self, nc, reconnects):
        pending = (await self._snapshot.consumer_info()).num_pending
        while pending:
            messages = await self._snapshot_batch(pending)
            # AckNone consumers may advance while a client is disconnected.
            _require_same_connection(nc, reconnects, "KV snapshot")
            for msg in messages:
                yield msg
            if messages:
                pending = messages[-1].metadata.num_pending
            else:
                pending = (await self._snapshot.consumer_info()).num_pending
        _require_same_connection(nc, reconnects, "KV snapshot")

    async def _receive_live(self, msg) -> None:
        entry = self._entry(msg)
        if entry is not None:
            await self._updates.put(entry)

    async def _start_live(self, watermark: int) -> None:
        self._live = await self._js.subscribe(
            self._subject,
            stream=self._stream,
            config=ConsumerConfig(opt_start_seq=watermark + 1),
            deliver_policy=DeliverPolicy.BY_START_SEQUENCE,
            ordered_consumer=True,
            headers_only=True,
            inactive_threshold=self._inactive_threshold,
            cb=self._receive_live,
        )

    async def _live_entries(self, nc, reconnects):
        while True:
            # Ordered push can stall after reconnect without delivering more.
            _require_same_connection(nc, reconnects, "live KV watch")
            try:
                entry = await asyncio.wait_for(self._updates.get(), timeout=1.0)
            except TimeoutError:
                continue
            _require_same_connection(nc, reconnects, "live KV watch")
            yield entry

    async def _initial_watermark(self) -> int:
        return 0 if self._snapshot_only else (await self._js.stream_info(self._stream)).state.last_seq

    async def _read_updates(self, nc, reconnects):
        watermark = await self._initial_watermark()
        await self._start_snapshot()
        async for msg in self._snapshot_messages(nc, reconnects):
            if not self._snapshot_only:
                watermark = max(watermark, msg.metadata.sequence.stream)
            entry = self._entry(msg)
            if entry is not None:
                yield entry
        await self._close_subscription(self._snapshot)
        self._snapshot = None
        if not self._snapshot_only:
            await self._start_live(watermark)
        yield None
        if not self._snapshot_only:
            async for entry in self._live_entries(nc, reconnects):
                yield entry

    async def _iterate(self):
        nc = self._js._nc
        reconnects = nc.stats["reconnects"]
        try:
            async with contextlib.aclosing(self._read_updates(nc, reconnects)) as updates:
                async for entry in updates:
                    yield entry
        finally:
            await self._close_subscription(self._snapshot)
            await self._close_subscription(self._live)

    async def stop(self):
        await self._iterator.aclose()
