"""One operator release catalog retaining the proof distinction between engines."""

from datetime import datetime
from typing import Literal, NotRequired, TypedDict
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.blazecore_release_catalog.adapters import read_archive_catalog
from app.blazecore_release_catalog.domain import ARCHIVE_PROVIDER, ArchiveCandidate
from app.blazecore_replacement.adapters import available as blaze_available
from app.db.base import get_db
from app.models.admin import AdminDetails
from app.xray_release_catalog.adapters import catalog as xray_catalog
from app.xray_release_catalog.domain import PROOF_TIER, PROVIDER, Entry
from app.xray_release_install.adapters import SqlInstall, available as xray_available

from .authentication import require_permission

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
    archive_digest: NotRequired[str]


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


def _blaze_entry(item: ArchiveCandidate, compatible: bool) -> ReleaseView:
    release = item.release
    return {"id": release.id, "tag": release.tag, "version": release.version, "channel": release.channel,
            "provider": ARCHIVE_PROVIDER, "status": "preparable" if compatible else "incompatible_node",
            "reason": None if compatible else "node_not_ready", "source_sha": release.source_sha,
            "published_at": release.published_at, "verification": "archive_attestation_on_prepare",
            "archive_digest": item.archive_digest}


async def _catalog(engine: Literal["xray", "blazecore"], node) -> CatalogView:
    if engine == "xray":
        xray = await xray_catalog.read()
        rows = [_xray_entry(item, xray_available(node)) for item in xray.entries]
        return {"catalog_revision": xray.revision, "observed_at": xray.observed_at, "status": xray.status,
                "channels": _channels(rows, xray.status), "releases": rows}
    blaze = await read_archive_catalog()
    rows = [_blaze_entry(item, blaze_available(node)) for item in blaze.candidates]
    return {"catalog_revision": blaze.revision, "observed_at": blaze.observed_at, "status": blaze.status,
            "channels": _channels(rows, blaze.status), "releases": rows}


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
    return await _catalog(engine, node)
