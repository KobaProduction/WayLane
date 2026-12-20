"""Recheck the reviewed image before cutover, independently of other releases."""

from dataclasses import replace

from app.blazecore_release_catalog.application import Catalog
from app.blazecore_release_catalog.domain import Entry, Selection, SelectionConflict, select_entry
from app.xray_release_catalog.domain import Artifact, SelectionConflict as XrayConflict, select_artifact

from .runtime import blaze_inventory, inventories, xray


async def verified_blaze(catalog: Catalog, choice: Selection, *, preparing: bool = False) -> Entry:
    inventory = blaze_inventory(catalog)
    reviewed = await inventory.read(inventories.cache)
    expected = select_entry(reviewed, choice)
    current = await inventory.evidence(catalog.read, preparing, choice.catalog_revision, choice.entry_id)
    if current.status == "unavailable":
        raise SelectionConflict("catalog_unavailable")
    try:
        actual = select_entry(current, replace(choice, catalog_revision=current.revision))
        if actual.release != expected.release:
            raise SelectionConflict("catalog_changed")
        return actual
    except SelectionConflict:
        await inventory.reconcile(inventories.cache, current)
        raise


async def verified_xray(identifier: str, revision: str, *, preparing: bool = False) -> Artifact:
    inventory = inventories.xray
    reviewed = await inventory.read(inventories.cache)
    expected = select_artifact(reviewed, identifier, revision)
    current = await inventory.evidence(lambda: xray.read(refresh=True), preparing, revision, identifier)
    try:
        actual = select_artifact(current, identifier, current.revision)
        before = next(item.release for item in reviewed.entries if item.release.id == identifier)
        after = next(item.release for item in current.entries if item.release.id == identifier)
        if before != after or expected != actual:
            raise XrayConflict("catalog_changed")
        return actual
    except XrayConflict:
        await inventory.reconcile(inventories.cache, current)
        raise
