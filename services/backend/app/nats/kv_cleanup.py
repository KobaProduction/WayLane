"""Remove old queue tombstones without deleting concurrently recreated keys."""

from __future__ import annotations

import contextlib
from dataclasses import dataclass
from datetime import UTC, datetime

from nats.js.client import JetStreamContext
from nats.js.errors import BucketNotFoundError

from app.nats.kv_watch import watch_kv


@dataclass
class _DeletedPrefix:
    protected: bool = False
    revision: int = 0
    count: int = 0


class _CompactionSnapshot:
    def __init__(self, cutoff: float):
        self.cutoff = cutoff
        self.prefixes: dict[str, _DeletedPrefix] = {}
        self.individual: list[tuple[str, int]] = []
        self.previous_revision = 0

    def observe(self, entry) -> None:
        # A broken LAST_PER_SUBJECT snapshot must never authorize a broad purge.
        if entry.revision <= self.previous_revision:
            raise RuntimeError("Unordered node-sync compaction snapshot")
        self.previous_revision = entry.revision
        parent, separator, _ = entry.key.rpartition(".")
        pattern = parent + ".*" if separator else entry.key
        prefix = self.prefixes.setdefault(pattern, _DeletedPrefix())
        if entry.operation not in ("DEL", "PURGE") or entry.created.timestamp() > self.cutoff:
            prefix.protected = True
        elif not prefix.protected:
            prefix.revision = entry.revision
            prefix.count += 1
        elif len(self.individual) < 1024:
            # Bound exact-key fallbacks after live work in the same family.
            self.individual.append((entry.key, entry.revision))


async def _complete_snapshot(watcher, cutoff: float) -> _CompactionSnapshot:
    snapshot = _CompactionSnapshot(cutoff)
    try:
        async for entry in watcher:
            if entry is None:
                return snapshot
            snapshot.observe(entry)
    finally:
        with contextlib.suppress(Exception):
            await watcher.stop()
    raise RuntimeError("Incomplete node-sync compaction snapshot")


async def _purge_snapshot(js: JetStreamContext, bucket: str, snapshot: _CompactionSnapshot) -> int:
    purged = 0
    for pattern, prefix in snapshot.prefixes.items():
        if prefix.count:
            # Concurrent writes always have a higher revision.
            await js.purge_stream(f"KV_{bucket}", subject=f"$KV.{bucket}.{pattern}", seq=prefix.revision + 1)
            purged += prefix.count
    for key, revision in snapshot.individual:
        await js.purge_stream(f"KV_{bucket}", subject=f"$KV.{bucket}.{key}", seq=revision + 1)
        purged += 1
    return purged


async def compact_deleted_keys(js: JetStreamContext, bucket: str, *, older_than: float = 300) -> int:
    try:
        kv = await js.key_value(bucket)
    except BucketNotFoundError:
        return 0
    watcher = await watch_kv(kv, ">", inactive_threshold=5, snapshot_only=True)
    cutoff = datetime.now(UTC).timestamp() - older_than
    snapshot = await _complete_snapshot(watcher, cutoff)
    return await _purge_snapshot(js, bucket, snapshot)
