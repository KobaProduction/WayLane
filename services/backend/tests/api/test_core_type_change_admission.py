import asyncio
from datetime import UTC, datetime
from uuid import uuid4

import pytest
from cryptography.fernet import Fernet
from sqlalchemy import delete, select

from app.core_runtime.adapters.keypair import generate_wireguard_keypair
from app.db.core_presets import core_preset_bindings
from app.db.models import (
    CoreConfig,
    node_agent_registrations,
    node_agent_xray_desired,
    node_agent_xray_managed_inbounds,
)
from tests.api import IS_SQLITE, TestSession, client
from tests.api.helpers import auth_headers, create_core, delete_core, unique_name
from tests.test_core_presets import core_example, sample_private


def snapshot(core_id):
    async def read():
        async with TestSession() as session:
            row = await session.get(CoreConfig, core_id)
            bindings = (await session.execute(
                select(core_preset_bindings).where(core_preset_bindings.c.core_id == core_id)
            )).mappings().all()
            desired = (await session.execute(
                select(node_agent_xray_desired).where(node_agent_xray_desired.c.source_core_id == core_id)
            )).mappings().all()
            return row.type, row.revision, row.name, row.config, bindings, desired

    return asyncio.run(read())


def assign_fixture_node(core_id, config):
    node_id = str(uuid4())

    async def add():
        async with TestSession() as session:
            now = datetime.now(UTC)
            await session.execute(node_agent_registrations.insert().values(
                node_uuid=node_id, secret_hash="0" * 64, display_name="Isolated fixture (no agent)",
                status="active", agent_version="fixture", capabilities={}, created_at=now,
            ))
            await session.execute(node_agent_xray_desired.insert().values(
                node_uuid=node_id, generation=4, action="deploy", image_version="fixture",
                source_core_id=core_id, config=config, updated_at=now,
            ))
            await session.commit()

    asyncio.run(add())
    return node_id


def unassign_fixture_node(node_id):
    async def remove():
        async with TestSession() as session:
            await session.execute(delete(node_agent_xray_managed_inbounds).where(
                node_agent_xray_managed_inbounds.c.node_uuid == node_id,
            ))
            await session.execute(delete(node_agent_xray_desired).where(node_agent_xray_desired.c.node_uuid == node_id))
            await session.execute(delete(node_agent_registrations).where(node_agent_registrations.c.node_uuid == node_id))
            await session.commit()

    asyncio.run(remove())


def update_core(headers, core_id, **payload):
    return client.put(f"/api/core/{core_id}", params={"restart_nodes": False}, headers=headers, json=payload)


@pytest.fixture
def bound_profile(access_token, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    headers = auth_headers(access_token)
    core_id = create_core(access_token, config=core_example())["id"]
    preset_id = None
    attached = False
    try:
        create = client.post("/api/core-presets", headers=headers, json={
            "name": unique_name("change_guard"), "kind": "reality",
            "data": {"private_key": sample_private(), "short_ids": ["aabb"]},
        })
        assert create.status_code == 201, create.text
        preset_id = create.json()["id"]
        bind = client.post("/api/core-presets/bindings", headers=headers, json={
            "core_id": core_id, "preset_id": preset_id, "inbound_tag": "reality-in",
        })
        assert bind.status_code == 200, bind.text
        attached = True
        yield headers, core_id, preset_id
    finally:
        if attached:
            unbind = client.post("/api/core-presets/bindings/reality/manual", headers=headers, json={
                "core_id": core_id, "inbound_tag": "reality-in", "private_key": sample_private(),
            })
            assert unbind.status_code == 200, unbind.text
        delete_core(access_token, core_id)
        if preset_id:
            assert client.delete(f"/api/core-presets/{preset_id}", headers=headers).status_code == 204


def test_attached_preset_blocks_type_change_before_writes_and_allows_same_type(bound_profile):
    headers, core_id, preset_id = bound_profile
    before = snapshot(core_id)
    request = {"type": "wg", "config": {"bogus": True}, "expected_revision": before[1]}
    denied = update_core(headers, core_id, **request)
    assert denied.status_code == 409, denied.text
    assert denied.json()["detail"] == "Cannot change core backend type while managed Xray presets are attached"
    assert snapshot(core_id) == before

    node_id = assign_fixture_node(core_id, before[3])
    try:
        assigned = snapshot(core_id)
        denied = update_core(headers, core_id, **request)
        assert denied.status_code == 409, denied.text
        assert denied.json()["detail"] == "Core is assigned to an autonomous Node; apply another profile first"
        assert snapshot(core_id) == assigned
    finally:
        unassign_fixture_node(node_id)

    without_bound_target = {"inbounds": [], "outbounds": before[3]["outbounds"]}
    denied = update_core(headers, core_id, type="xray", config=without_bound_target, expected_revision=before[1])
    assert denied.status_code == 422, denied.text
    assert denied.json()["detail"] == "Core requires exactly one inbound matching tag 'reality-in'"
    assert snapshot(core_id) == before

    edited = core_example()
    supplied_key = edited["inbounds"][0]["streamSettings"]["realitySettings"]["privateKey"]
    allowed = update_core(headers, core_id, type="xray", config=edited, expected_revision=before[1])
    assert allowed.status_code == 200, allowed.text
    assert supplied_key not in allowed.text
    after = snapshot(core_id)
    assert after[1] == before[1] + 1
    assert after[0] == "xray" and after[4] == before[4]
    projected = after[3]["inbounds"][0]["streamSettings"]["realitySettings"]
    assert projected["waylanePresetId"] == preset_id
    assert "privateKey" not in projected


def test_unbound_profile_can_change_to_a_valid_type(access_token):
    headers = auth_headers(access_token)
    core_id = create_core(access_token, config=core_example())["id"]
    try:
        before = snapshot(core_id)
        private, _ = generate_wireguard_keypair()
        config = {
            "interface_name": unique_name("wg_type_change"), "private_key": private,
            "listen_port": 51820, "address": ["198.18.11.1/24"],
        }
        denied = update_core(headers, core_id, type="wg", config=config, expected_revision=before[1])
        assert denied.status_code == 409, denied.text
        assert denied.json()["detail"] == "Xray configuration must contain an inbound list"
        assert snapshot(core_id) == before

        # The existing managed-admission check requires an inbound list even for unassigned profiles.
        config["inbounds"] = []
        changed = update_core(headers, core_id, type="wg", config=config, expected_revision=before[1])
        assert changed.status_code == 200, changed.text
        after = snapshot(core_id)
        assert after[0] == "wg" and after[1] == before[1] + 1
        assert after[3] == config
        assert not after[4] and not after[5]
    finally:
        delete_core(access_token, core_id)


def editor_versions(headers, core_id):
    response = client.get(f"/api/cores/history/xray/{core_id}", headers=headers)
    assert response.status_code == 200, response.text
    return response.json()


def revise_profile(headers, core, label):
    response = update_core(
        headers, core["id"], type="xray", config=core_example(),
        name=unique_name(label), expected_revision=core["revision"],
    )
    assert response.status_code == 200, response.text
    assert response.json()["revision"] == core["revision"] + 1


@pytest.mark.skipif(not IS_SQLITE, reason="SQLite reuses the highest deleted Core rowid")
@pytest.mark.parametrize("bulk", [False, True], ids=["single", "bulk"])
def test_deleted_core_history_cannot_reattach_to_reused_id(access_token, monkeypatch, bulk):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    headers = auth_headers(access_token)
    owned_ids = set()
    try:
        retained = create_core(access_token, config=core_example(), name=unique_name("retained"))
        owned_ids.add(retained["id"])
        revise_profile(headers, retained, "retained_revision")
        retained_versions = editor_versions(headers, retained["id"])
        assert [row["revision"] for row in retained_versions] == [1]

        retired = create_core(access_token, config=core_example(), name=unique_name("retired"))
        retired_id = retired["id"]
        owned_ids.add(retired_id)
        revise_profile(headers, retired, "retired_revision")
        assert [row["revision"] for row in editor_versions(headers, retired_id)] == [1]

        if bulk:
            response = client.post("/api/cores/bulk/delete", json={"ids": [retired_id]}, headers=headers)
            assert response.status_code == 200, response.text
        else:
            response = client.delete(f"/api/core/{retired_id}", headers=headers)
            assert response.status_code == 204, response.text
        owned_ids.remove(retired_id)
        assert editor_versions(headers, retired_id) == []
        assert editor_versions(headers, retained["id"]) == retained_versions

        replacement = create_core(access_token, config=core_example(), name=unique_name("replacement"))
        owned_ids.add(replacement["id"])
        assert replacement["id"] == retired_id
        assert editor_versions(headers, replacement["id"]) == []
        revise_profile(headers, replacement, "replacement_revision")
        assert [row["revision"] for row in editor_versions(headers, replacement["id"])] == [1]
        draft = client.get(f"/api/cores/history/xray/{replacement['id']}/1/draft", headers=headers)
        assert draft.status_code == 200, draft.text
        assert draft.json()["name"] == replacement["name"]
        assert editor_versions(headers, retained["id"]) == retained_versions
    finally:
        for core_id in sorted(owned_ids, reverse=True):
            delete_core(access_token, core_id)


@pytest.mark.parametrize("backend", ["wg", "xray"])
def test_numeric_editor_omitted_type_keeps_stored_engine_and_checks_the_loaded_revision(access_token, backend):
    headers = auth_headers(access_token)
    config = core_example()
    if backend == "wg":
        private, _ = generate_wireguard_keypair()
        config = {
            "interface_name": unique_name("wg_fence"), "private_key": private,
            "listen_port": 51820, "address": ["198.18.11.1/24"],
        }
    core = create_core(access_token, config=config, type=backend)
    core_id, revision = core["id"], core["revision"]
    try:
        edited_name = unique_name("edit_fenced")
        update = update_core(headers, core_id, config=config, name=edited_name, expected_revision=revision)
        assert update.status_code == 200 and update.json()["type"] == backend
        stale = update_core(headers, core_id, config=config, name="Rejected", expected_revision=revision)
        assert stale.status_code == 409
        assert snapshot(core_id)[:3] == (backend, revision + 1, edited_name)

        # Older API integrations still use the revision-less PUT; the panel does not.
        legacy = update_core(headers, core_id, config=config, name=unique_name("legacy_client"))
        assert legacy.status_code == 200 and legacy.json()["type"] == backend
        assert legacy.json()["revision"] == revision + 2
    finally:
        delete_core(access_token, core_id)


def register_managed_fixture_inbound(node_id):
    async def insert():
        async with TestSession.begin() as session:
            await session.execute(node_agent_xray_managed_inbounds.insert().values(
                node_uuid=node_id, inbound_tag="retained-managed-inbound", created_at=datetime.now(UTC),
            ))

    asyncio.run(insert())


def test_native_wireguard_edit_refuses_inconsistent_existing_xray_bindings(access_token):
    headers = auth_headers(access_token)
    private, _ = generate_wireguard_keypair()
    config = {
        "interface_name": unique_name("wg_fence"), "private_key": private,
        "listen_port": 51820, "address": ["198.18.11.1/24"],
    }
    core = create_core(access_token, config=config, type="wg")
    core_id = core["id"]
    node = assign_fixture_node(core_id, core_example())
    try:
        register_managed_fixture_inbound(node)
        previous = snapshot(core_id)
        refused = update_core(headers, core_id, config=config, name="Rejected", expected_revision=core["revision"])
        assert refused.status_code == 409
        assert refused.json()["detail"] == "A native document cannot serve assigned Xray managed inbounds"
        assert snapshot(core_id) == previous
    finally:
        unassign_fixture_node(node)
        delete_core(access_token, core_id)
