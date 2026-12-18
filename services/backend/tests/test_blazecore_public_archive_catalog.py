"""Authoritative metadata and provenance for the explicit public native archive provider."""

import json
from dataclasses import replace
from hashlib import sha256

import httpx
import pytest

from app.blazecore_release_catalog import adapters
from app.blazecore_release_catalog.application import ArchiveCatalog
from app.blazecore_release_catalog.domain import (
    ARCHIVE_LAUNCHER_IMAGE,
    ARCHIVE_MAX_SIZE,
    ARCHIVE_NAME,
    ARCHIVE_PROVIDER,
    ArchiveSelectionConflict,
    Selection,
)

PAYLOAD = b"fixture archive bytes"
DIGEST = "sha256:" + sha256(PAYLOAD).hexdigest()
SOURCE = "b" * 40
TAG_OBJECT = "c" * 40
REPOSITORY = "/repos/KobaProduction/BlazeCore"
CDN = "https://release-assets.githubusercontent.com/github-production-release-asset/1454288900/asset?signed=fixture"


def _asset(**overrides):
    return {"id": 13, "name": ARCHIVE_NAME, "state": "uploaded", "size": len(PAYLOAD), "digest": DIGEST,
            "browser_download_url": "https://unused.invalid/never-used", **overrides}


def _release(**overrides):
    return {"id": 123, "tag_name": "v0.33", "draft": False, "prerelease": False,
            "published_at": "2026-12-18T14:37:05Z", "assets": [_asset()], **overrides}


def _receipt(*, subject=ARCHIVE_NAME, repo="1454288900"):
    return json.dumps([{"verificationResult": {
        "signature": {"certificate": {"sourceRepositoryIdentifier": repo}},
        "statement": {"predicateType": "https://slsa.dev/provenance/v1",
                      "subject": [{"name": subject, "digest": {"sha256": DIGEST.removeprefix("sha256:")}}]},
    }}]).encode()


class ArchiveFixture:
    def __init__(self):
        self.rows = [_release()]
        self.source = SOURCE
        self.redirect = CDN
        self.cdn_bytes = PAYLOAD
        self.downloads = []
        self.proofs = 0

    def request(self, request):
        assert "authorization" not in request.headers and "cookie" not in request.headers
        if request.url.host == "api.github.com":
            return self.metadata(request.url.path)
        self.downloads.append(request.url.host)
        if request.url.host == "github.com":
            assert request.url.path == f"/KobaProduction/BlazeCore/releases/download/v0.33/{ARCHIVE_NAME}"
            assert request.headers["accept-encoding"] == "identity"
            return httpx.Response(302, headers={"location": self.redirect})
        assert str(request.url) == CDN
        return httpx.Response(200, content=self.cdn_bytes)

    def metadata(self, path):
        if path == f"{REPOSITORY}/releases":
            return httpx.Response(200, json=self.rows)
        if path == f"{REPOSITORY}/releases/latest":
            return httpx.Response(404)
        if path == f"{REPOSITORY}/git/ref/tags/v0.33":
            return httpx.Response(200, json={"ref": "refs/tags/v0.33", "object": {"type": "tag", "sha": TAG_OBJECT}})
        if path == f"{REPOSITORY}/git/tags/{TAG_OBJECT}":
            return httpx.Response(200, json={"sha": TAG_OBJECT, "object": {"type": "commit", "sha": self.source}})
        assert path == f"{REPOSITORY}/attestations/{DIGEST}"
        self.proofs += 1
        return httpx.Response(200, json={"attestations": [{"bundle": {"mediaType": "fixture"}}]})

    def catalog(self, binary):
        return ArchiveCatalog(adapters.GitHubArchiveSource(binary=binary, transport=httpx.MockTransport(self.request)))


@pytest.mark.asyncio
async def test_public_archive_metadata_prepares_one_verified_terminal_artifact_and_caches_proof(tmp_path, monkeypatch):
    fixture = ArchiveFixture()
    binary = str(tmp_path / "trusted-gh")
    catalog = fixture.catalog(binary)
    verified = []

    async def verify(executable, source, payload, proof, *, source_ref, workflow):
        assert executable == binary and source == SOURCE and source_ref == "refs/heads/master"
        assert workflow == "KobaProduction/BlazeCore/.github/workflows/build.yml"
        assert payload.name == ARCHIVE_NAME and payload.read_bytes() == PAYLOAD
        assert proof.read_bytes() == b'{"mediaType":"fixture"}'
        verified.append(payload)
        return _receipt()

    monkeypatch.setattr(adapters, "_verify_process", verify)
    candidates = await catalog.read()
    assert candidates.status == "ready" and len(candidates.candidates) == 1
    assert candidates.candidates[0].release.source_sha == SOURCE
    assert not fixture.downloads and not fixture.proofs
    choice = Selection("gh:123", candidates.revision, DIGEST)
    artifact = await catalog.resolve(choice)
    assert (artifact.provider, artifact.release_id, artifact.tag, artifact.version, artifact.source_sha) == (
        ARCHIVE_PROVIDER, "gh:123", "v0.33", "0.33", SOURCE,
    )
    assert (artifact.asset_id, artifact.asset_name, artifact.asset_size, artifact.archive_digest) == (
        13, ARCHIVE_NAME, len(PAYLOAD), DIGEST,
    )
    assert artifact.launcher_image == ARCHIVE_LAUNCHER_IMAGE
    assert await catalog.resolve(choice) == artifact
    assert fixture.downloads == ["github.com", "release-assets.githubusercontent.com"] and fixture.proofs == 1
    assert len(verified) == 1 and not verified[0].exists()


@pytest.mark.asyncio
async def test_archive_selection_rechecks_current_source_id_size_and_digest_before_download(tmp_path):
    fixture = ArchiveFixture()
    catalog = fixture.catalog(str(tmp_path / "trusted-gh"))
    snapshot = await catalog.read()
    choice = Selection("gh:123", snapshot.revision, DIGEST)
    with pytest.raises(ArchiveSelectionConflict, match="catalog_changed"):
        await catalog.resolve(replace(choice, digest="sha256:" + "d" * 64))
    fixture.source = "e" * 40
    with pytest.raises(ArchiveSelectionConflict, match="catalog_changed"):
        await catalog.resolve(choice)
    latest = await catalog.read()
    fixture.rows = [_release(assets=[_asset(id=14, size=len(PAYLOAD) + 1)])]
    with pytest.raises(ArchiveSelectionConflict, match="catalog_changed"):
        await catalog.resolve(replace(choice, catalog_revision=latest.revision))
    assert not fixture.downloads


@pytest.mark.asyncio
@pytest.mark.parametrize("release", [
    _release(prerelease=True),
    _release(draft=True),
    _release(tag_name="v0.33.0"),
    _release(assets=[_asset(digest=None)]),
    _release(assets=[_asset(), _asset(id=14)]),
    _release(assets=[_asset(size=ARCHIVE_MAX_SIZE + 1)]),
])
async def test_archive_catalog_excludes_noncanonical_or_ambiguous_metadata(tmp_path, release):
    fixture = ArchiveFixture()
    fixture.rows = [release]
    catalog = fixture.catalog(str(tmp_path / "trusted-gh"))
    snapshot = await catalog.read()
    assert snapshot.status == "ready" and snapshot.candidates == ()
    assert not fixture.downloads and not fixture.proofs


@pytest.mark.asyncio
@pytest.mark.parametrize("body", [b"\x00" * len(PAYLOAD), PAYLOAD + b"!"])
async def test_archive_preparation_refuses_mismatched_download_before_attestation(tmp_path, body):
    fixture = ArchiveFixture()
    fixture.cdn_bytes = body
    catalog = fixture.catalog(str(tmp_path / "trusted-gh"))
    snapshot = await catalog.read()
    with pytest.raises(ArchiveSelectionConflict, match="archive_digest_mismatch"):
        await catalog.resolve(Selection("gh:123", snapshot.revision, DIGEST))
    assert not fixture.proofs


@pytest.mark.asyncio
async def test_archive_download_does_not_follow_unapproved_redirect(tmp_path):
    fixture = ArchiveFixture()
    fixture.redirect = "https://other.invalid/release"
    catalog = fixture.catalog(str(tmp_path / "trusted-gh"))
    snapshot = await catalog.read()
    with pytest.raises(ArchiveSelectionConflict, match="archive_unavailable"):
        await catalog.resolve(Selection("gh:123", snapshot.revision, DIGEST))
    assert fixture.downloads == ["github.com"] and not fixture.proofs


@pytest.mark.asyncio
@pytest.mark.parametrize("receipt", [_receipt(repo="1234512345"), _receipt(subject="different-file.tar.gz"), b"null"])
async def test_verified_bundle_must_bind_exact_repo_and_archive_subject(tmp_path, monkeypatch, receipt):
    fixture = ArchiveFixture()
    catalog = fixture.catalog(str(tmp_path / "trusted-gh"))

    async def verify(*args, **kwargs):
        return receipt

    monkeypatch.setattr(adapters, "_verify_process", verify)
    snapshot = await catalog.read()
    with pytest.raises(ArchiveSelectionConflict, match="archive_attestation_unverified"):
        await catalog.resolve(Selection("gh:123", snapshot.revision, DIGEST))
    assert fixture.proofs == 1


def test_verified_archive_catalog_distinguishes_official_nightly_and_stable_promotion():
    from datetime import UTC, datetime

    from app.blazecore_release_catalog.domain import ArchiveSnapshot

    nightly = adapters._potential_archive(_release(prerelease=True, name="BlazeCore Nightly 0.33"))
    stable = adapters._potential_archive(_release(name="BlazeCore Stable 0.33"))
    assert nightly.release.channel == "nightly" and stable.release.channel == "stable"
    assert nightly.archive_digest == stable.archive_digest
    assert adapters._potential_archive(_release(prerelease=True, name="other prerelease")) is None
    now = datetime.now(UTC)
    assert ArchiveSnapshot(now, "ready", (nightly,)).revision != ArchiveSnapshot(now, "ready", (stable,)).revision



def test_identical_archive_nightly_is_not_a_distinct_upgrade_from_stable():
    stable = adapters._potential_archive(_release(name="BlazeCore Stable 0.33"))
    duplicate = adapters._potential_archive(_release(id=124, tag_name="v0.34", prerelease=True, name="BlazeCore Nightly 0.34"))
    distinct = adapters._potential_archive(_release(id=125, tag_name="v0.35", prerelease=True, name="BlazeCore Nightly 0.35",
                                                   assets=[_asset(digest="sha256:" + "d" * 64)]))
    assert adapters._canonical_archive_order((duplicate, distinct, stable)) == (distinct, stable)
