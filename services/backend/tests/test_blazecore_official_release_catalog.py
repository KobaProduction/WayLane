"""Offline catalog contracts including registry denial and exact immutable confirmation."""

from dataclasses import replace
from datetime import UTC, datetime

import httpx
import pytest
from pydantic import ValidationError

from app.blazecore_control.domain import (
    DesiredChange,
    NodeCapabilities,
    StateConflict,
    authorize_desired,
    next_generation,
)
from app.blazecore_control.domain.official import OfficialRelease, decode_official_config, encode_official_config
from app.blazecore_control.domain.release import BLAZE_STABLE_IMAGE, valid_blaze_image, valid_managed_config
from app.blazecore_release_catalog.adapters import GitHubReleaseSource
from app.blazecore_release_catalog.domain import Entry, Release, Selection, SelectionConflict, Snapshot, select_entry
from app.models.blazecore_release import BlazeDesiredInput

DIGEST = "sha256:" + "a" * 64
SOURCE = "b" * 40
IMAGE = "ghcr.io/kobaproduction/blazecore@" + DIGEST
NOW = datetime(2030, 1, 1, tzinfo=UTC)
RELEASE = Release("gh:123", "v0.33", "stable", NOW, SOURCE)


class NoAttestation:
    async def verify(self, client, release, manifest):
        pytest.fail("A registry denial must not be passed to any verifier")


@pytest.mark.asyncio
async def test_official_release_visible_but_not_selectable_on_anonymous_registry_denial():
    def remote(request):
        assert request.url.host in {"api.github.com", "ghcr.io"}
        if request.url.path.endswith("/releases"):
            return httpx.Response(200, json=[{
                "id": 123, "tag_name": "v0.33", "draft": False, "prerelease": False,
                "published_at": NOW.isoformat(), "body": "sha256:" + "a" * 64,
            }])
        assert request.url.path == "/token" and "authorization" not in request.headers
        return httpx.Response(401)
    source = GitHubReleaseSource(NoAttestation(), transport=httpx.MockTransport(remote))
    assert await source.entries() == (Entry(replace(RELEASE, source_sha=None), "registry_unavailable", reason="registry_auth_required"),)


def test_selection_fences_catalog_and_only_uses_exact_immutable_digest():
    entry = Entry(RELEASE, "selectable", DIGEST)
    snapshot = Snapshot(NOW, "ready", (entry,))
    selection = Selection(RELEASE.id, snapshot.revision, DIGEST)
    assert select_entry(snapshot, selection) == entry
    with pytest.raises(SelectionConflict):
        select_entry(snapshot, replace(selection, digest="sha256:" + "c" * 64))
    with pytest.raises(SelectionConflict):
        select_entry(snapshot, replace(selection, catalog_revision="0" * 64))
    blocked = replace(snapshot, status="partial", entries=(replace(entry, status="unverified"),))
    with pytest.raises(SelectionConflict):
        select_entry(blocked, replace(selection, catalog_revision=blocked.revision))


def test_raw_canonical_reference_cannot_bypass_reviewed_release_selection():
    assert valid_blaze_image(IMAGE)
    assert not valid_blaze_image("ghcr.io/kobaproduction/blazecore:v0.33")
    with pytest.raises(ValidationError):
        BlazeDesiredInput(action="deploy", expected_generation=0, image=IMAGE)
    assert BlazeDesiredInput(action="deploy", expected_generation=0, image=BLAZE_STABLE_IMAGE).image == BLAZE_STABLE_IMAGE
    choice = {"id": "gh:123", "catalog_revision": "a" * 64, "expected_digest": DIGEST}
    assert BlazeDesiredInput(action="deploy", expected_generation=0, release=choice).image is None
    with pytest.raises(ValidationError):
        BlazeDesiredInput(action="stop", expected_generation=0, release=choice)


def test_canonical_generation_requires_additive_capability_and_acknowledged_stop():
    release = OfficialRelease(RELEASE.id, RELEASE.tag, SOURCE)
    change = DesiredChange("fixture", 5, "deploy", IMAGE, True, release)
    with pytest.raises(StateConflict, match="official"):
        authorize_desired(NodeCapabilities(True, True, True), change, BLAZE_STABLE_IMAGE)
    authorize_desired(NodeCapabilities(True, True, True, True), change, BLAZE_STABLE_IMAGE)
    current = {"generation": 5, "applied_generation": 4, "runtime_status": "stopped", "reported_at": NOW}
    with pytest.raises(StateConflict, match="acknowledge"):
        next_generation(current, change, 10)
    assert next_generation({**current, "applied_generation": 5}, change, 10) == 6


def test_canonical_config_preserves_exact_version_and_never_admits_management():
    release = OfficialRelease(RELEASE.id, RELEASE.tag, SOURCE)
    config = encode_official_config(release)
    assert decode_official_config(config).version == "0.33"
    assert valid_managed_config(IMAGE, config)
    config["seed"]["management"] = {"untrusted": True}
    assert not valid_managed_config(IMAGE, config)


@pytest.mark.asyncio
async def test_official_format_uses_v1_without_management_and_requires_exact_result():
    from app.blazecore_control.domain.official import OFFICIAL_IMAGE_CAPABILITY
    from app.blazecore_control.domain.release import BLAZE_CORE_ID
    from app.node_binary_transport.adapters import AgentBinarySession, new_message

    session = AgentBinarySession("synthetic", "synthetic-only")
    session._session_capabilities = {OFFICIAL_IMAGE_CAPABILITY}
    session._last_sent_blaze_generation = 5
    session._last_sent_official_blaze = (5, IMAGE, "0.33")
    release = OfficialRelease(RELEASE.id, RELEASE.tag, SOURCE)
    pending = {"action": "deploy", "generation": 5, "image": IMAGE, "config": encode_official_config(release)}
    desired = session._blaze_desired_payload(pending)
    assert desired["config"]["version"] == 1 and "management" not in desired["config"]
    for measured, allowed in (({}, False), ({"image": IMAGE, "version": "0.31"}, False),
                              ({"image": BLAZE_STABLE_IMAGE, "version": "0.33"}, False),
                              ({"image": IMAGE, "version": "0.33"}, True)):
        frame = new_message("result", session.node_uuid, core_id=BLAZE_CORE_ID, generation=5,
                            status="running", payload=measured)
        assert session._matches_official_blaze_result(frame) is allowed


def test_receipt_only_exposes_reported_version_for_confirmed_running_generation():
    from app.blazecore_control.domain import confirmed_official_version

    release = OfficialRelease(RELEASE.id, RELEASE.tag, SOURCE)
    row = {"generation": 5, "applied_generation": 4, "image": IMAGE, "reported_at": NOW,
           "runtime_status": "running", "config": encode_official_config(release)}
    assert confirmed_official_version(row) is None
    assert confirmed_official_version({**row, "applied_generation": 5, "reported_at": None}) is None
    assert confirmed_official_version({**row, "applied_generation": 5}) == "0.33"


@pytest.mark.asyncio
async def test_public_bundle_validates_exact_manifest_bytes_and_canonical_subject(monkeypatch, tmp_path):
    from app.blazecore_release_catalog import adapters

    binary_path = str(tmp_path / "gh-fixture")
    raw = b'{"schemaVersion":2}'
    index = adapters._Manifest({}, adapters._digest(raw), raw)

    def signed_bundle(request):
        assert request.url.host == "api.github.com" and request.url.path.endswith("/attestations/" + index.digest)
        assert "authorization" not in request.headers
        return httpx.Response(200, json={"attestations": [{"bundle": {"mediaType": "fixture"}}]})

    async def verify(binary, source_sha, payload, proof):
        assert binary == binary_path and source_sha == SOURCE
        assert payload.read_bytes() == raw and proof.read_bytes() == b'{"mediaType":"fixture"}'
        return bytes(output)

    def receipt(name, repository_id="1454288900"):
        import json

        subject = {"name": name, "digest": {"sha256": index.digest.removeprefix("sha256:")}}
        return json.dumps([{"verificationResult": {
            "signature": {"certificate": {"sourceRepositoryIdentifier": repository_id}},
            "statement": {"predicateType": "https://slsa.dev/provenance/v1", "subject": [subject]},
        }}]).encode()

    monkeypatch.setattr(adapters, "_verify_process", verify)
    verifier = adapters.GitHubAttestation(binary_path)
    output = receipt("ghcr.io/a-different-project/blazecore")
    async with httpx.AsyncClient(transport=httpx.MockTransport(signed_bundle)) as client:
        assert not await verifier.verify(client, RELEASE, index)
        output = receipt("ghcr.io/kobaproduction/blazecore", repository_id="9999999")
        assert not await verifier.verify(client, RELEASE, index)
        output = receipt("ghcr.io/kobaproduction/blazecore")
        assert await verifier.verify(client, RELEASE, index)


@pytest.mark.asyncio
async def test_busy_gh_state_retries_cleanup_without_repeating_proof(monkeypatch, tmp_path):
    from unittest.mock import AsyncMock

    from app.blazecore_release_catalog import adapters

    directory = adapters.TemporaryDirectory(dir=tmp_path)
    cleanup = directory.cleanup
    attempts = []

    def busy_once():
        attempts.append(directory.name)
        if len(attempts) == 1:
            raise PermissionError("gh/device-id")
        cleanup()

    monkeypatch.setattr(directory, "cleanup", busy_once)
    monkeypatch.setattr(adapters, "TemporaryDirectory", lambda **kwargs: directory)
    verify = AsyncMock(return_value=b"measured")
    monkeypatch.setattr(adapters, "_verify_process", verify)
    manifest = adapters._Manifest({}, adapters._digest(b"{}"), b"{}")
    assert await adapters._measure_image("gh", SOURCE, manifest, b"bundle") == b"measured"
    verify.assert_awaited_once()
    assert len(attempts) == 2 and not list(tmp_path.iterdir())


@pytest.mark.asyncio
async def test_locked_pending_official_generation_cannot_accept_a_legacy_shaped_report(tmp_path, monkeypatch):
    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

    from app.blazecore_control.domain.official import OFFICIAL_IMAGE_CAPABILITY
    from app.blazecore_control.domain.release import (
        BLAZE_CAPABILITY,
        BLAZE_CORE_ID,
        BLAZE_MANAGEMENT_CAPABILITY,
        BLAZE_RELEASE_SELECTION_CAPABILITY,
    )
    from app.db.models import node_agent_blazecore_desired as desired
    from app.node_binary_transport import adapters as control
    from tests.node_registry_fixture import node_http

    caps = {BLAZE_CAPABILITY, BLAZE_MANAGEMENT_CAPABILITY, BLAZE_RELEASE_SELECTION_CAPABILITY, OFFICIAL_IMAGE_CAPABILITY}
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'node-http.db'}")
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    monkeypatch.setattr(control, "SessionLocal", sessions)
    release = OfficialRelease(RELEASE.id, RELEASE.tag, SOURCE)
    try:
        async with node_http(tmp_path) as http:
            registered = (await http.post("/api/node-registry/classic")).json()
            node = registered["node_uuid"]
            path = f"/api/node-registry/nodes/{node}/blazecore"
            async with sessions() as db:
                await db.execute(desired.insert().values(
                    node_uuid=node, generation=5, applied_generation=4, action="deploy", image=IMAGE,
                    config=encode_official_config(release), runtime_status="pending", updated_at=NOW,
                ))
                await db.commit()
            session = control.AgentBinarySession(node, registered["node_token"])
            session._session_capabilities = caps
            # The generic delivery watermark alone must never authorize this canonical release.
            session._last_sent_blaze_generation = 5
            unsolicited = control.new_message("result", node, core_id=BLAZE_CORE_ID, generation=5, status="running")
            await session._receive_result(unsolicited)
            assert (await session.outgoing.get()).status == "stale"
            pending = (await http.get(path)).json()
            assert pending["status"] == "pending" and pending["applied_generation"] == 4
            assert "reported_version" not in pending

            session._last_sent_blaze_generation = 0
            async with sessions() as db:
                await session._push_blaze_desired(db, caps)
            outgoing = await session.outgoing.get()
            assert outgoing.generation == 5 and outgoing.payload["version"] == "0.33"
            measured = control.new_message("result", node, core_id=BLAZE_CORE_ID, generation=5, status="running",
                                           payload={"image": IMAGE, "version": "0.33"})
            await session._receive_result(measured)
            assert (await session.outgoing.get()).status == "accepted"
            running = (await http.get(path)).json()
            assert (running["status"], running["applied_generation"], running["reported_version"]) == ("running", 5, "0.33")
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_panel_key_used_only_for_ghcr_pull_scope_and_invalidated_on_rotation(monkeypatch):
    import base64

    from cryptography.fernet import Fernet

    from app.node_oci_settings.adapters.ghcr import SharedKey, exchange
    from app.routers.node_blazecore_catalog_http import _catalog_for
    from app.tls_material.adapters.vault import encrypt_private_key

    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    key = SharedKey("reader", encrypt_private_key("test-secret"), NOW)
    rotated = replace(key, encrypted=encrypt_private_key("other"))
    assert _catalog_for(key) is _catalog_for(key)
    assert _catalog_for(key) is not _catalog_for(rotated)
    assert _catalog_for(rotated) is not _catalog_for(None)
    paths = []

    def remote(request):
        paths.append(request.url.path)
        if request.url.path == "/token":
            assert request.url.host == "ghcr.io"
            assert request.url.params["scope"] == "repository:kobaproduction/blazecore:pull"
            assert request.headers["authorization"] == "Basic " + base64.b64encode(b"reader:test-secret").decode()
            return httpx.Response(200, json={"token": "scoped-grant"})
        if request.url.host == "api.github.com":
            assert "authorization" not in request.headers
            if request.url.path.endswith("/releases"):
                return httpx.Response(200, json=[{
                    "id": 123, "tag_name": "v0.33", "draft": False, "prerelease": False,
                    "published_at": NOW.isoformat(),
                }])
            return httpx.Response(200, json={"sha": SOURCE})
        assert request.url.host == "ghcr.io"
        assert request.headers["authorization"] == "Bearer scoped-grant"
        return httpx.Response(403)

    transport = httpx.MockTransport(remote)
    source = GitHubReleaseSource(NoAttestation(), transport=transport, key=key)
    entries = await source.entries()
    assert paths[-1].endswith("/manifests/v0.33")
    assert entries[0].reason == "registry_auth_required"
    assert "test-secret" not in repr(entries) and "scoped-grant" not in repr(entries)
    async with httpx.AsyncClient(transport=transport) as client:
        with pytest.raises(ValueError):
            await exchange(client, key, "ghcr.io/third/party")
