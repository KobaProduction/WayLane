"""Offline proof of exact released Xray pins without claiming XTLS attestation."""

import hashlib
import json

import httpx
import pytest

from app.xray_release_catalog import adapters as upstream
from app.xray_release_catalog.application import Catalog
from app.xray_release_catalog.domain import PACKAGE, SelectionConflict

TAG = "v26.11.9"
VERSION = TAG[1:]
SOURCE = "d" * 40
REPO = "/repos/XTLS/Xray-core"
REGISTRY = "/v2/xtls/xray-core"


def _raw(item):
    return json.dumps(item, sort_keys=True).encode()


def _digest(raw):
    return "sha256:" + hashlib.sha256(raw).hexdigest()


def _descriptor(raw, media):
    return {"digest": _digest(raw), "size": len(raw), "mediaType": media}


def _response(raw, media):
    return httpx.Response(200, content=raw, headers={"Content-Type": media, "Docker-Content-Digest": _digest(raw)})


def _release(tag=TAG, *, prerelease=False, identifier=7):
    return {"id": identifier, "tag_name": tag, "prerelease": prerelease, "draft": False,
            "published_at": "2026-12-18T16:00:00Z"}


class OfficialFixture:
    def __init__(self):
        self.version = VERSION
        self.platform = "amd64"
        self.ref = SOURCE
        self.release_rows = [_release(), _release("nightly", prerelease=True, identifier=8)]
        self.paths = []
        self.double_platform = False

    def request(self, request):
        path = request.url.path
        self.paths.append(path)
        if request.url.host == "api.github.com":
            assert "authorization" not in request.headers
            if path == f"{REPO}/releases":
                return httpx.Response(200, json=self.release_rows)
            if path == f"{REPO}/releases/latest":
                return httpx.Response(404)
            assert path == f"{REPO}/git/ref/tags/{TAG}"
            return httpx.Response(200, json={"ref": "refs/tags/" + TAG, "object": {"type": "commit", "sha": self.ref}})
        assert request.url.host == "ghcr.io"
        if path == "/token":
            assert request.url.params["scope"] == "repository:xtls/xray-core:pull"
            return httpx.Response(200, json={"token": "explicit-anonymous-fixture"})
        assert request.headers.get("authorization") == "Bearer explicit-anonymous-fixture"
        return self.registry(path)

    def registry(self, path):
        idx, mf, cf = upstream._INDEX[0], upstream._MANIFEST[0], upstream._CONFIG[0]
        config = _raw({"os": "linux", "architecture": self.platform, "config": {}})
        child = _raw({"schemaVersion": 2, "mediaType": mf, "config": _descriptor(config, cf)})
        entry = {**_descriptor(child, mf), "platform": {"os": "linux", "architecture": "amd64"}}
        index = _raw({"schemaVersion": 2, "mediaType": idx, "manifests": [entry] * (2 if self.double_platform else 1)})
        if path == f"{REGISTRY}/manifests/{self.version}":
            return _response(index, idx)
        if path == f"{REGISTRY}/manifests/{_digest(child)}":
            return _response(child, mf)
        if path == f"{REGISTRY}/blobs/{_digest(config)}":
            return _response(config, cf)
        return httpx.Response(404)

    def catalog(self):
        return Catalog(upstream.GitHubXrayReleaseSource(httpx.MockTransport(self.request)))


@pytest.mark.asyncio
async def test_official_version_resolves_rehashed_platform_child_not_a_floating_tag():
    remote = OfficialFixture()
    catalog = remote.catalog()
    snapshot = await catalog.read()
    assert len(snapshot.entries) == 1 and snapshot.status == "ready"
    entry = snapshot.entries[0]
    assert entry.release.channel == "stable" and entry.source_sha == SOURCE
    verified = await catalog.resolve(entry.release.id, snapshot.revision)
    assert verified.version == VERSION and verified.source_sha == SOURCE
    assert verified.image.startswith(PACKAGE + "@sha256:")
    assert f"{REGISTRY}/manifests/{verified.image.split('@')[1]}" in remote.paths
    assert not any(path.endswith(("/nightly", "/latest", "/pre-release")) for path in remote.paths)
    remote.ref = "e" * 40
    with pytest.raises(SelectionConflict, match="catalog_changed"):
        await catalog.resolve(entry.release.id, snapshot.revision)


@pytest.mark.asyncio
@pytest.mark.parametrize("defect", ["double-platform", "wrong-config", "missing-tag"])
async def test_no_alias_or_wrong_platform_when_exact_official_oci_proof_unavailable(defect):
    remote = OfficialFixture()
    remote.double_platform = defect == "double-platform"
    remote.platform = "arm64" if defect == "wrong-config" else "amd64"
    remote.version = "fixture-missing" if defect == "missing-tag" else VERSION
    snapshot = await remote.catalog().read()
    assert snapshot.status == "partial" and snapshot.entries[0].status != "preparable"
    assert snapshot.entries[0].artifact is None


@pytest.mark.asyncio
async def test_browsing_reuses_inventory_but_installation_rechecks_tags():
    from dataclasses import replace
    from datetime import timedelta

    remote = OfficialFixture()
    catalog = remote.catalog()
    first = await catalog.read()
    paths = remote.paths.copy()
    catalog.snapshot = replace(first, observed_at=first.observed_at - timedelta(minutes=12))
    assert (await catalog.read()).revision == first.revision
    assert remote.paths == paths
    remote.ref = "e" * 40
    with pytest.raises(SelectionConflict, match="catalog_changed"):
        await catalog.resolve(first.entries[0].release.id, first.revision)
    assert len(remote.paths) > len(paths)


@pytest.mark.asyncio
async def test_versioned_nightly_is_distinct_from_an_ordinary_preview_and_floating_alias():
    remote = OfficialFixture()
    remote.release_rows[0].update(prerelease=True, name=f"Xray-core Nightly {TAG}")
    snapshot = await remote.catalog().read()
    entry, = snapshot.entries
    assert entry.release.channel == "nightly" and entry.status == "preparable"
    assert upstream._release(_release(prerelease=True)).channel == "prerelease"
