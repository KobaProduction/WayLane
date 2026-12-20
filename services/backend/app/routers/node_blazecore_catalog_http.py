"""Resolve a reviewed immutable release, with no change to the live Node release manager."""

from datetime import UTC, datetime, timedelta
from typing import Literal, TypedDict

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.blazecore_control.domain import DesiredChange, failed_initial_install
from app.blazecore_control.domain.official import OFFICIAL_IMAGE_CAPABILITY, OfficialRelease
from app.blazecore_control.domain.release import (
    BLAZE_CAPABILITY,
    BLAZE_MANAGEMENT_CAPABILITY,
    BLAZE_RELEASE_SELECTION_CAPABILITY,
    BLAZE_STABLE_IMAGE,
)
from app.blazecore_release_catalog.domain import Channel, Entry, Selection, SelectionConflict, Status
from app.core_runtime.adapters.node_commands import prepared_release
from app.db.models import node_agent_blazecore_desired as desired, node_agent_registrations as registrations
from app.models.blazecore_release import BlazeDesiredInput, OfficialSelectionInput
from app.node_oci_settings.adapters.ghcr import PULL_CAPABILITY, panel_key
from app.release_inventory.adapters.runtime import blaze_inventory, catalog_for as _catalog_for, inventories
from app.release_inventory.adapters.selection import verified_blaze

_REQUIRED = {
    BLAZE_CAPABILITY, BLAZE_MANAGEMENT_CAPABILITY, BLAZE_RELEASE_SELECTION_CAPABILITY, OFFICIAL_IMAGE_CAPABILITY,
}


type Availability = Literal["selectable", "incompatible_node", "needs_stop", "registry_unavailable", "unverified"]


class ReleaseView(TypedDict):
    id: str
    channel: Channel
    tag: str
    version: str
    source_sha: str | None
    published_at: datetime
    image: str | None
    status: Availability
    reason: str | None


class HistoricalView(TypedDict):
    id: str
    image: str
    label: str


class CatalogView(TypedDict):
    catalog_revision: str
    observed_at: datetime
    status: Status
    releases: list[ReleaseView]
    historical: list[HistoricalView]


def _recent(last_seen: datetime | None) -> bool:
    if last_seen is None:
        return False
    if last_seen.tzinfo is None:
        last_seen = last_seen.replace(tzinfo=UTC)
    return last_seen >= datetime.now(UTC) - timedelta(seconds=90)


async def _target(db: AsyncSession, node: str):
    fields = registrations.c
    query = select(
        fields.status, fields.capabilities, fields.last_seen_at,
        desired.c.generation, desired.c.applied_generation, desired.c.runtime_status, desired.c.reported_at,
        desired.c.action, desired.c.last_error,
    ).select_from(registrations.outerjoin(desired, fields.node_uuid == desired.c.node_uuid))
    row = (await db.execute(query.where(fields.node_uuid == node))).mappings().one_or_none()
    if row is None:
        raise HTTPException(404, "Node not registered")
    key = await panel_key(db)
    return {**row, "private_registry": key is not None}, _catalog_for(key)


def _availability(entry: Entry, row) -> tuple[Availability, str | None]:
    if entry.status != "selectable":
        return entry.status, entry.reason
    if row["status"] != "approved" or not _recent(row["last_seen_at"]):
        return "incompatible_node", "node_not_ready"
    if row["private_registry"] and PULL_CAPABILITY not in (row["capabilities"] or ()):
        return "incompatible_node", "registry_pull_capability_missing"
    if not _REQUIRED.issubset(row["capabilities"] or ()):
        return "incompatible_node", "core_release_capability_missing"
    stopped = (row["runtime_status"] == "stopped" and row["generation"] == row["applied_generation"]
               and row["reported_at"] is not None)
    if row["generation"] is not None and not stopped and not failed_initial_install(row):
        return "needs_stop", "runtime_must_be_stopped"
    return "selectable", None


def _entry(entry: Entry, row) -> ReleaseView:
    release = entry.release
    status, reason = _availability(entry, row)
    return {"id": release.id, "channel": release.channel, "tag": release.tag, "version": release.version,
            "source_sha": release.source_sha, "published_at": release.published_at, "image": entry.image,
            "status": status, "reason": reason}


async def release_catalog(db: AsyncSession, node: str) -> CatalogView:
    target, catalog = await _target(db, node)
    await db.rollback()
    snapshot = await blaze_inventory(catalog).read(inventories.cache)
    return {
        "catalog_revision": snapshot.revision, "observed_at": snapshot.observed_at, "status": snapshot.status,
        "releases": [_entry(entry, target) for entry in snapshot.entries],
        "historical": [{"id": "pilot-0.1.3", "image": BLAZE_STABLE_IMAGE, "label": "0.1.3"}],
    }


async def checked_release(db, node: str, choice: OfficialSelectionInput, generation: int, *, preparing=False):
    target, catalog = await _target(db, node)
    await db.rollback()
    if (target["generation"] or 0) != generation:
        raise HTTPException(409, {"code": "stale_generation"})
    selection = Selection(choice.id, choice.catalog_revision, choice.expected_digest)
    try:
        entry = await verified_blaze(catalog, selection, preparing=preparing)
    except SelectionConflict as exc:
        code = "catalog_unavailable" if str(exc) == "catalog_unavailable" else "catalog_changed"
        raise HTTPException(409, {"code": code}) from exc
    status, reason = _availability(entry, target)
    if status != "selectable" and not (preparing and status == "needs_stop"):
        raise HTTPException(409, {"code": reason or "release_unverified"})
    if entry.image is None or entry.release.source_sha is None:
        raise HTTPException(409, {"code": "release_unverified"})
    return entry


async def verified_desired(db: AsyncSession, node: str, body: BlazeDesiredInput) -> DesiredChange:
    if body.release is None:
        return DesiredChange(node, body.expected_generation, body.action, body.image, body.preserve_configuration)
    staged = await prepared_release(db, node, "blazecore", body.expected_generation, body.release.model_dump())
    if staged:
        release = OfficialRelease(body.release.id, "v" + staged["version"], staged["review"]["source_sha"])
        await db.rollback()
        return DesiredChange(node, body.expected_generation, "deploy", staged["image"], True, release)
    entry = await checked_release(db, node, body.release, body.expected_generation)
    release = OfficialRelease(entry.release.id, entry.release.tag, entry.release.source_sha)
    return DesiredChange(node, body.expected_generation, "deploy", entry.image, True, release)
