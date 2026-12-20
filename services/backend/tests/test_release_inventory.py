"""Shared release discovery, independent of registration and install permissions."""

import asyncio
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock

import pytest
from valkey.exceptions import ConnectionError

from app.blazecore_release_catalog import domain as blaze
from app.node_oci_settings.adapters.ghcr import SharedKey
from app.release_inventory.adapters import selection
from app.release_inventory.adapters.blaze import BlazeInventory
from app.release_inventory.adapters.cache import Inventory
from app.release_inventory.adapters.runtime import PanelInventories, blaze_inventory, catalog_for
from app.xray_release_catalog import domain as xray


class MemoryStore:
    def __init__(self):
        self.items = {}

    async def set(self, key, value, *, ex, nx=False):
        assert ex > 0
        if nx and key in self.items:
            return False
        self.items[key] = value
        return True

    async def get(self, key):
        return self.items.get(key)

    async def exists(self, key):
        return key in self.items


def snapshot(model):
    now = datetime.now(UTC)
    if model is blaze.Snapshot:
        release = blaze.Release("gh:1", "v0.36", "nightly", now, "a" * 40)
        entry = blaze.Entry(release, "selectable", "sha256:" + "b" * 64)
    else:
        release = xray.Release("gh:1", "v26.11.9", "26.11.9", "stable", now)
        image = xray.Artifact("ghcr.io/xtls/xray-core@sha256:" + "b" * 64, release.version, "a" * 40)
        entry = xray.Entry(release, "preparable", source_sha=image.source_sha, artifact=image)
    return model(now, "ready", (entry,))


@pytest.mark.asyncio
@pytest.mark.parametrize("model", [blaze.Snapshot, xray.Snapshot])
async def test_cold_concurrency_restart_and_revision(model):
    store = MemoryStore()
    listing = snapshot(model)
    discover = AsyncMock(return_value=listing)
    inventory = Inventory("test", model, discover)
    assert await asyncio.gather(*(inventory.read(store) for _ in range(20))) == [listing] * 20
    restored = await Inventory("test", model, discover).read(store)
    assert restored == listing
    assert restored.revision == listing.revision
    discover.assert_awaited_once()


@pytest.mark.asyncio
async def test_background_refresh_does_not_block_or_erase_previous_listing():
    store = MemoryStore()
    previous = replace(snapshot(blaze.Snapshot), observed_at=datetime.now(UTC) - timedelta(hours=2))
    waiting = asyncio.Event()
    release = asyncio.Event()

    async def failure():
        waiting.set()
        await release.wait()
        return blaze.Snapshot(datetime.now(UTC), "unavailable", ())

    inventory = Inventory("test", blaze.Snapshot, failure)
    inventory.snapshot = previous
    store.items[inventory.key] = inventory.codec.dump_json(previous)
    task = asyncio.create_task(inventory.refresh(store))
    await asyncio.wait_for(waiting.wait(), timeout=1)
    assert await asyncio.wait_for(inventory.read(store), timeout=1) == previous
    release.set()
    await task
    assert await inventory.read(store) == previous
    other = Inventory("test", blaze.Snapshot, AsyncMock(side_effect=AssertionError))
    assert await other.read(store) == previous


@pytest.mark.asyncio
async def test_cold_error_has_shared_backoff_and_no_empty_list_overwrite():
    store = MemoryStore()
    error = xray.Snapshot(datetime.now(UTC), "unavailable", ())
    discover = AsyncMock(return_value=error)
    for _ in range(2):
        inventory = Inventory("test", xray.Snapshot, discover)
        assert (await inventory.read(store)).status == "unavailable"
        assert inventory.key not in store.items
    discover.assert_awaited_once()


@pytest.mark.asyncio
async def test_expired_or_invalid_cache_and_valkey_outage_fall_back():
    previous = replace(snapshot(xray.Snapshot), observed_at=datetime.now(UTC) - timedelta(days=8))
    store = MemoryStore()
    fresh = snapshot(xray.Snapshot)
    for raw in (b"invalid", b"{}", None):
        inventory = Inventory("test", xray.Snapshot, AsyncMock(return_value=fresh))
        inventory.snapshot = previous
        store.items = {inventory.key: raw}
        assert await inventory.read(store) == fresh
    store = AsyncMock()
    store.get.side_effect = store.set.side_effect = ConnectionError()
    assert await Inventory("test", xray.Snapshot, AsyncMock(return_value=fresh)).read(store) == fresh


def test_private_catalog_scope_follows_rotation_and_has_no_credentials():
    key = SharedKey("reader", "encrypted-one", datetime.now(UTC))
    scopes = [blaze_inventory(catalog_for(value)).key for value in (key, replace(key, encrypted="encrypted-two"), None)]
    assert len(set(scopes)) == 3
    assert "reader" not in repr(scopes) and "encrypted" not in repr(scopes)


@pytest.mark.asyncio
async def test_two_workers_claim_one_remote_refresh():
    store = MemoryStore()
    listing = snapshot(xray.Snapshot)

    async def remote():
        await asyncio.sleep(0)
        return listing

    discover = AsyncMock(side_effect=remote)
    workers = [Inventory("xray", xray.Snapshot, discover) for _ in range(2)]
    results = await asyncio.gather(*(worker.read(store) for worker in workers))
    assert results == [listing, listing]
    discover.assert_awaited_once()


@pytest.mark.asyncio
async def test_failed_release_checks_do_not_displace_a_working_catalog():
    store = MemoryStore()
    previous = replace(snapshot(blaze.Snapshot), observed_at=datetime.now(UTC) - timedelta(hours=2))
    broken = replace(previous.entries[0], status="registry_unavailable", digest=None)
    failed = blaze.Snapshot(datetime.now(UTC), "partial", (broken,))
    inventory = Inventory("test", blaze.Snapshot, AsyncMock(return_value=failed))
    store.items[inventory.key] = inventory.codec.dump_json(previous)
    assert await inventory.read(store) == previous
    assert store.items[inventory.key] == inventory.codec.dump_json(previous)


@pytest.mark.asyncio
async def test_blaze_rechecks_the_reviewed_build_independently_of_other_versions(monkeypatch):
    original = snapshot(blaze.Snapshot)
    selected, = original.entries
    other = replace(selected, release=replace(selected.release, id="gh:2", tag="v0.31"), status="unverified")
    listed = replace(original, status="partial", entries=(selected, other))
    inventory = Inventory("test", blaze.Snapshot, AsyncMock(return_value=listed))
    monkeypatch.setattr(selection, "blaze_inventory", lambda catalog: inventory)
    catalog = AsyncMock()
    catalog.read.return_value = original
    choice = blaze.Selection(selected.release.id, listed.revision, selected.digest)
    assert await selection.verified_blaze(catalog, choice, preparing=True) == selected
    assert await selection.verified_blaze(catalog, choice) == selected
    catalog.read.assert_awaited_once()
    with pytest.raises(blaze.SelectionConflict):
        await selection.verified_blaze(catalog, replace(choice, digest="sha256:" + "d" * 64))
    for changed in (replace(selected, digest="sha256:" + "c" * 64),
                    replace(selected, release=replace(selected.release, source_sha="c" * 40))):
        catalog.read.return_value = replace(original, entries=(changed,))
        with pytest.raises(blaze.SelectionConflict):
            await selection.verified_blaze(catalog, choice, preparing=True)


@pytest.mark.asyncio
async def test_xray_preflight_pins_the_selected_artifact(monkeypatch):
    original = snapshot(xray.Snapshot)
    selected, = original.entries
    inventory = Inventory("test", xray.Snapshot, AsyncMock(return_value=original))
    remote = AsyncMock(return_value=replace(original, status="partial"))
    monkeypatch.setattr(selection.inventories, "xray", inventory)
    monkeypatch.setattr(selection.xray, "read", remote)
    args = (selected.release.id, original.revision)
    assert await selection.verified_xray(*args, preparing=True) == selected.artifact
    assert await selection.verified_xray(*args) == selected.artifact
    remote.assert_awaited_once_with(refresh=True)
    artifact = replace(selected.artifact, source_sha="d" * 40)
    remote.return_value = replace(original, entries=(replace(selected, artifact=artifact),))
    with pytest.raises(xray.SelectionConflict):
        await selection.verified_xray(*args, preparing=True)


def stable_listing():
    listing = snapshot(blaze.Snapshot)
    row, = listing.entries
    stable = replace(row, release=replace(row.release, channel="stable"))
    return replace(listing, entries=(stable,))


def failed_proof(row, pending=None):
    return replace(row, status="unverified", digest=None, reason="official_attestation_unverified",
                   pending_digest=pending)


@pytest.mark.asyncio
async def test_worker_rechecks_only_failed_proofs_and_keeps_discovery_deadline():
    store = MemoryStore()
    catalog = AsyncMock()
    listing = stable_listing()
    row, = listing.entries
    other = replace(row, release=replace(row.release, id="gh:2", tag="v0.33"))
    previous = replace(listing, observed_at=listing.observed_at - timedelta(seconds=61),
                       status="partial", entries=(failed_proof(row), other))
    inventory = BlazeInventory("test", catalog)
    store.items[inventory.key] = inventory.codec.dump_json(previous)
    catalog.recheck.return_value = listing
    await inventory.refresh(store)
    assert inventory.snapshot.entries == (row, other)
    assert inventory.snapshot.status == "ready"
    assert inventory.snapshot.revision != previous.revision
    assert inventory._refresh_at(inventory.snapshot) == previous.observed_at + timedelta(hours=1)
    restored = await BlazeInventory("test", catalog).read(store)
    assert restored == inventory.snapshot
    catalog.recheck.assert_awaited_once_with((replace(row.release, source_sha=None),))
    catalog.read.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize("change", ["transient", "rejection", "different_digest", "different_source"])
async def test_only_exact_temporary_failure_keeps_confirmed_listing(change):
    original = stable_listing()
    row, = original.entries
    pending = row.digest if change != "rejection" else None
    if change == "different_digest":
        pending = "sha256:" + "d" * 64
    failed = failed_proof(row, pending)
    if change == "different_source":
        failed = replace(failed, release=replace(row.release, source_sha="c" * 40))
    current = replace(original, status="partial", entries=(failed,))
    catalog = AsyncMock()
    catalog.read.return_value = current
    inventory = BlazeInventory("test", catalog)
    inventory.snapshot = replace(original, observed_at=original.observed_at - timedelta(hours=1))
    await inventory.refresh(None)
    listed, = inventory.snapshot.entries
    assert inventory._refresh_at(inventory.snapshot) == current.observed_at + timedelta(minutes=1)
    if change != "transient":
        assert listed == failed and listed.image is None
        return
    assert listed.image == row.image and inventory.snapshot.revision == original.revision
    proof = await inventory.evidence(catalog.read, True, original.revision, row.release.id)
    with pytest.raises(blaze.SelectionConflict):
        blaze.select_entry(proof, blaze.Selection(row.release.id, proof.revision, row.digest))
    # A prolonged outage cannot extend a previously cached success indefinitely.
    inventory.snapshot = replace(inventory.snapshot, observed_at=original.observed_at - timedelta(hours=1))
    await inventory.refresh(None)
    assert inventory.snapshot.entries == (failed,)


@pytest.mark.asyncio
async def test_failed_proof_retries_back_off_without_postponing_full_refresh():
    catalog = AsyncMock()
    listing = stable_listing()
    row, = listing.entries
    failed = replace(listing, status="partial", entries=(failed_proof(row),))
    catalog.recheck.return_value = failed
    inventory = BlazeInventory("test", catalog)
    inventory.snapshot = replace(failed, observed_at=failed.observed_at - timedelta(minutes=59))
    await inventory.refresh(None)
    assert inventory.snapshot.retry_count == 1
    assert inventory._refresh_at(inventory.snapshot) == failed.observed_at + timedelta(minutes=1)
    await inventory.refresh(None)
    catalog.recheck.assert_awaited_once()
    catalog.read.assert_not_awaited()


@pytest.mark.asyncio
async def test_worker_updates_revision_without_valkey_while_reads_serve_previous():
    panel = PanelInventories()
    listing = stable_listing()
    row, = listing.entries
    previous = replace(listing, observed_at=listing.observed_at - timedelta(minutes=2),
                       status="partial", entries=(failed_proof(row),))
    catalog = AsyncMock()
    inventory = BlazeInventory("test", catalog)
    inventory.snapshot = previous
    started, finish = asyncio.Event(), asyncio.Event()

    async def verify(_releases):
        started.set()
        await finish.wait()
        return listing

    catalog.recheck.side_effect = verify
    task = asyncio.create_task(panel._refresh("blazecore", inventory))
    await asyncio.wait_for(started.wait(), 1)
    try:
        assert await asyncio.wait_for(inventory.read(None), 1) == previous
    finally:
        finish.set()
        await task
    assert panel.revisions["blazecore"] == listing.revision
    assert (await inventory.read(None)).entries == listing.entries
    catalog.recheck.assert_awaited_once()
