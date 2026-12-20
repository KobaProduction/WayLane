"""The release channel selects a published image tag, not operator permissions."""

import json
from hashlib import sha256
from types import SimpleNamespace
from unittest.mock import AsyncMock

import httpx
import pytest
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.blazecore_release_catalog.adapters import GitHubAttestation, GitHubReleaseSource
from app.blazecore_release_catalog.application import Catalog
from app.core_runtime.adapters import node_commands as runtime
from app.routers import node_blazecore_catalog_http as routes
from tests.node_registry_fixture import node_http

COMMIT = "b" * 40
PREVIEW = f"sha-{COMMIT}-v0.38"
PACKAGE = "/v2/kobaproduction/blazecore"


def digest(data):
    return "sha256:" + sha256(data).hexdigest()


def fixture(*, revision=COMMIT, missing=False, preview=True, nightly=False):
    config = json.dumps({"architecture": "amd64", "os": "linux", "config": {
        "Labels": {"org.opencontainers.image.revision": revision},
    }}).encode()
    manifest = json.dumps({"mediaType": "application/vnd.oci.image.manifest.v1+json",
                           "config": {"digest": digest(config)}}).encode()
    index = json.dumps({"mediaType": "application/vnd.oci.image.index.v1+json", "manifests": [{
        "platform": {"os": "linux", "architecture": "amd64"}, "digest": digest(manifest),
    }]}).encode()

    def handle(request):
        path = request.url.path
        if path.endswith("/actions/workflows/build.yml/runs"):
            assert "authorization" not in request.headers
            return httpx.Response(200, json={"workflow_runs": [{
                "id": 789, "run_number": 38, "head_sha": COMMIT, "event": "push", "head_branch": "master",
                "conclusion": "success", "created_at": "2026-12-19T13:15:00Z",
            }]})
        if path == f"{PACKAGE}/tags/list":
            assert request.headers["authorization"] == "Bearer test-pull"
            return httpx.Response(200, json={"tags": [PREVIEW]})
        if path.endswith("/releases") and nightly:
            return httpx.Response(200, json=[])
        if path.endswith("/releases"):
            return httpx.Response(200, json=[{
                "id": 38, "tag_name": "v0.38", "prerelease": preview, "draft": False,
                "published_at": "2026-12-19T13:15:00Z",
            }])
        if path.endswith("/commits/v0.38"):
            return httpx.Response(200, json={"sha": COMMIT})
        assert request.url.host == "ghcr.io"
        if path == "/token":
            return httpx.Response(200, json={"token": "test-pull"})
        if path == f"{PACKAGE}/manifests/{PREVIEW if preview else 'v0.38'}":
            return httpx.Response(404) if missing else httpx.Response(200, content=index)
        if path == f"{PACKAGE}/manifests/{digest(manifest)}":
            return httpx.Response(200, content=manifest)
        assert path == f"{PACKAGE}/blobs/{digest(config)}"
        return httpx.Response(200, content=config)

    verifier = AsyncMock()
    verifier.verify.return_value = False
    source = GitHubReleaseSource(verifier, transport=httpx.MockTransport(handle))
    return Catalog(source), verifier, digest(index)


async def confirm_stage(tmp_path, node, operation, image):
    database = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'node-http.db'}")
    try:
        async with async_sessionmaker(database, expire_on_commit=False)() as db:
            command, = await runtime.claim(db, node)
            assert command["operation_id"] == operation and command["request"]["image"] == image
            receipt = SimpleNamespace(core_id="blazecore/default", operation="prepare", generation=1, status="ok")
            payload = {"operation_id": operation, "version": "0.38", "image": image}
            await runtime.receive_result(db, node, receipt, payload)
            assert await runtime.prepared_blaze(db, node, payload)
    finally:
        await database.dispose()


@pytest.mark.asyncio
@pytest.mark.parametrize("channel", ["prerelease", "nightly"])
async def test_preview_selected_and_queued_from_both_catalogs(tmp_path, monkeypatch, channel):
    catalog, verifier, pin = fixture(nightly=channel == "nightly")
    monkeypatch.setattr(routes, "_catalog_for", lambda key: catalog)
    async with node_http(tmp_path) as client:
        node = (await client.post("/api/node-registry/classic")).json()
        seen = await client.post("/api/node-control/heartbeat", json={
            "node_uuid": node["node_uuid"], "node_version": "fixture", "capabilities": sorted(routes._REQUIRED | {"core.runtime.v1", "core.prepare.v1"}),
        }, headers={"x-node-secret": node["node_token"]})
        assert seen.status_code == 200
        path = "/api/node-registry/nodes/" + node["node_uuid"]
        inventory = (await client.get(path + "/core-releases?engine=blazecore")).json()
        assert inventory["channels"][channel] == "listed"
        assert inventory["releases"][0]["status"] == "preparable"
        result = (await client.get(path + "/blazecore/releases")).json()
        row, = result["releases"]
        assert (row["tag"], row["channel"], row["status"], row["reason"]) == ("v0.38", channel, "selectable", None)
        assert row["image"] == "ghcr.io/kobaproduction/blazecore@" + pin
        selection = {"id": row["id"], "catalog_revision": result["catalog_revision"], "expected_digest": pin}
        prepare = {"engine": "blazecore", "expected_generation": 0, "release": selection}
        assert (await client.post(path + "/runtime/prepare-install", json=prepare)).status_code == 204
        stage = await client.post(path + "/runtime/stage-install", json=prepare)
        assert stage.status_code == 202
        assert stage.json()["generation"] == 1 and stage.json()["status"] == "pending"
        operation = stage.json()["operation_id"]
        assert (await client.get(path + "/runtime/prepare/" + operation)).json()["status"] == "pending"
        stale = {**prepare, "expected_generation": 2}
        assert (await client.post(path + "/runtime/prepare-install", json=stale)).status_code == 409
        await confirm_stage(tmp_path, node["node_uuid"], operation, row["image"])
        monkeypatch.setattr(routes, "checked_release", AsyncMock(side_effect=AssertionError("catalog after stop")))
        queued = await client.put(path + "/blazecore", json={
            "action": "deploy", "release": selection, "expected_generation": 0,
        })
        assert queued.status_code == 200 and queued.json()["status"] == "pending"
        verifier.verify.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize(("changes", "reason"), [
    ({"missing": True}, "registry_image_unavailable"),
    ({"revision": "c" * 40}, "image_metadata_unverified"),
    ({"preview": False}, "official_attestation_unverified"),
])
async def test_missing_and_mismatched_images_do_not_fall_back_to_master(changes, reason):
    catalog, verifier, _ = fixture(**changes)
    entry, = (await catalog.read()).entries
    assert entry.reason == reason and entry.image is None
    assert verifier.verify.await_count == int(changes.get("preview") is False)


@pytest.mark.asyncio
async def test_retained_nightly_uses_the_matching_workflow_and_oci_image_without_a_release():
    catalog, verifier, pin = fixture(nightly=True)
    snapshot = await catalog.read()
    entry, = snapshot.entries
    assert (entry.release.channel, entry.release.tag, entry.release.id) == ("nightly", "v0.38", "gh:789")
    assert entry.status == "selectable" and entry.digest == pin
    assert entry.release.source_sha == COMMIT
    verifier.verify.assert_not_awaited()


@pytest.mark.asyncio
async def test_timeout_logs_cause_and_targeted_retry_does_not_cache_partial_evidence(monkeypatch, tmp_path, caplog):
    catalog, verifier, pin = fixture(preview=False)
    catalog.source.attestation = GitHubAttestation(str(tmp_path / "gh"))
    failing = AsyncMock(side_effect=httpx.ReadTimeout("sensitive content"))
    monkeypatch.setattr("app.blazecore_release_catalog.adapters._public_bundles", failing)
    row, = (await catalog.read()).entries
    assert row.image is None and row.pending_digest == pin
    assert "v0.38" in caplog.text and "ReadTimeout" in caplog.text
    assert "sensitive content" not in caplog.text
    verifier.verify.return_value = True
    catalog.source.attestation = verifier
    checked, = (await catalog.recheck((row.release,))).entries
    assert checked.digest == pin and checked.status == "selectable"
    assert catalog.snapshot is None
    assert (await catalog.read()).entries == (checked,)
    assert verifier.verify.await_count == 2
