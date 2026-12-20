"""One operator release catalog retaining the proof distinction between engines."""

from datetime import datetime
from typing import Literal, TypedDict
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.base import get_db
from app.models.admin import AdminDetails
from app.release_inventory.adapters.runtime import inventories
from app.xray_release_catalog.domain import PROOF_TIER, PROVIDER, Entry
from app.xray_release_install.adapters import SqlInstall, available as xray_available

from .authentication import require_permission
from .node_blazecore_catalog_http import ReleaseView as ImageRelease, release_catalog

router = APIRouter(tags=["Core versions"])
type Channel = Literal["stable", "prerelease", "nightly"]
type ChannelState = Literal["listed", "not_published", "unavailable"]
type ProviderStatus = Literal["preparable", "incompatible_node", "unverified", "unavailable"]
type CatalogStatus = Literal["ready", "partial", "unavailable"]


class ReleaseView(TypedDict):
    id: str
    tag: str
    version: str
    channel: Channel
    provider: str
    status: ProviderStatus
    reason: str | None
    source_sha: str | None
    published_at: datetime
    verification: str


class ChannelView(TypedDict):
    stable: ChannelState
    prerelease: ChannelState
    nightly: ChannelState


class CatalogView(TypedDict):
    catalog_revision: str
    observed_at: datetime
    status: CatalogStatus
    channels: ChannelView
    releases: list[ReleaseView]


def _channels(rows: list[ReleaseView], status: CatalogStatus) -> ChannelView:
    if status == "unavailable":
        return {"stable": "unavailable", "prerelease": "unavailable", "nightly": "unavailable"}
    available = {row["channel"] for row in rows}
    return {"stable": "listed" if "stable" in available else "not_published",
            "prerelease": "listed" if "prerelease" in available else "not_published",
            "nightly": "listed" if "nightly" in available else "not_published"}


def _xray_entry(item: Entry, compatible: bool) -> ReleaseView:
    release = item.release
    blocked = item.status == "preparable" and not compatible
    return {"id": release.id, "tag": release.tag, "version": release.version, "channel": release.channel,
            "provider": PROVIDER, "status": "incompatible_node" if blocked else item.status,
            "reason": "node_not_ready" if blocked else item.reason, "source_sha": item.source_sha,
            "published_at": release.published_at, "verification": PROOF_TIER}


def _blaze_image(item: ImageRelease) -> ReleaseView:
    status: ProviderStatus = "preparable" if item["status"] == "selectable" else "unavailable"
    return {"id": item["id"], "tag": item["tag"], "version": item["version"], "channel": item["channel"],
            "provider": "official_oci", "status": status, "reason": item["reason"], "source_sha": item["source_sha"],
            "published_at": item["published_at"], "verification": "official_image"}


async def _catalog(engine: Literal["xray", "blazecore"], node, db: AsyncSession, node_uuid: UUID) -> CatalogView:
    if engine == "xray":
        xray = await inventories.xray.read(inventories.cache)
        rows = [_xray_entry(item, xray_available(node)) for item in xray.entries]
        return {"catalog_revision": xray.revision, "observed_at": xray.observed_at, "status": xray.status,
                "channels": _channels(rows, xray.status), "releases": rows}
    blaze = await release_catalog(db, str(node_uuid))
    rows = [_blaze_image(item) for item in blaze["releases"]]
    return {"catalog_revision": blaze["catalog_revision"], "observed_at": blaze["observed_at"],
            "status": blaze["status"], "channels": _channels(rows, blaze["status"]), "releases": rows}


@router.get("/nodes/{node_uuid}/core-releases", response_model=CatalogView)
async def core_releases(
    node_uuid: UUID, engine: Literal["xray", "blazecore"], response: Response, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "read")),
):
    node = await SqlInstall(db).registration(str(node_uuid))
    if node is None:
        raise HTTPException(404, "Node not registered")
    await db.rollback()
    response.headers["Cache-Control"] = "private, no-store"
    return await _catalog(engine, node, db, node_uuid)
