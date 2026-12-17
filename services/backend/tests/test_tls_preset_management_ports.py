"""Prove TLS rotation history, protection and transactional application boundaries."""

from datetime import UTC, datetime

import pytest
import pytest_asyncio
from cryptography.fernet import Fernet
from fastapi import HTTPException
from sqlalchemy import insert, select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.db.base import Base
from app.db.models import node_agent_xray_desired
from app.db.tls import agent_tls_bindings, tls_presets
from app.operation.tls_presets import decrypt_private_key, token_digest
from app.routers import tls_presets as routes
from app.routers.node_registry import create_classic_node
from app.tls_preset_management.application import TlsPresetManagement
from app.tls_preset_management.domain import (
    CertificateMaterial,
    ManagementError,
    PresetControlState,
    ProtectedCertificate,
)
from tests.test_tls_presets import make_pair

NOW = datetime(2030, 1, 1, tzinfo=UTC)
MATERIAL = CertificateMaterial("synthetic-public", "synthetic-private")
CERTIFICATE = ProtectedCertificate("synthetic-public", "synthetic-encrypted", "digest", "CN=fake", NOW)
PRESET = "fixture"


class FakePorts:
    def __init__(self):
        self.events = []
        self.state = PresetControlState(7, "synthetic-digest")
        self.cas_succeeds = True
        self.classic = False
        self.blocks = 0
        self.agents = False
        self.blazecore = False

    async def control_state(self, preset_id):
        self.events.append(("read", preset_id))
        return self.state

    def protect(self, material):
        assert material is MATERIAL
        self.events.append("protect")
        return CERTIFICATE

    async def dependent_block_count(self, preset_id):
        self.events.append(("impact", preset_id))
        return self.blocks

    async def replace_certificate(self, preset_id, revision, certificate, when):
        self.events.append(("replace", preset_id, revision, certificate, when))
        return self.cas_succeeds

    async def rotation_agents(self, preset_id):
        self.events.append(("agents", preset_id))
        return ["one", "two"]

    async def queue(self, node_uuid):
        self.events.append(("queue", node_uuid))

    async def rollback(self):
        self.events.append("rollback")

    async def commit(self):
        self.events.append("commit")

    def new_webhook_credentials(self):
        self.events.append("new_token")
        return "wltls_one_time", "synthetic-token-digest"

    def token_matches(self, token, expected_digest):
        self.events.append(("match", token, expected_digest))
        return token == "wltls_valid" and expected_digest == "synthetic-digest"

    async def store_webhook_digest(self, preset_id, digest):
        self.events.append(("digest", preset_id, digest))

    async def has_classic_bindings(self, preset_id):
        self.events.append(("classic", preset_id))
        return self.classic

    async def has_agent_bindings(self, preset_id):
        self.events.append(("agent_binding", preset_id))
        return self.agents

    async def has_blazecore_profiles(self, preset_id):
        self.events.append(("blaze", preset_id))
        return self.blazecore

    async def delete(self, preset_id):
        self.events.append(("delete", preset_id))

    def use_case(self):
        return TlsPresetManagement(self, self, self, now=lambda: NOW, new_id=lambda: PRESET)


@pytest.mark.asyncio
async def test_rotation_protects_then_cas_queues_agents_and_commits_once():
    ports = FakePorts()
    ports.blocks = 3
    result = await ports.use_case().rotate(PRESET, MATERIAL)
    assert (result.revision, result.agent_count, result.dependent_block_count) == (8, 2, 3)
    assert ports.events == [
        ("read", PRESET), "protect", ("impact", PRESET), ("replace", PRESET, 7, CERTIFICATE, NOW),
        ("agents", PRESET), ("queue", "one"), ("queue", "two"), "commit",
    ]
    assert "synthetic-private" not in repr(MATERIAL)
    assert "synthetic-encrypted" not in repr(CERTIFICATE)


@pytest.mark.asyncio
async def test_rotation_conflict_rolls_back_before_dispatch():
    ports = FakePorts()
    ports.cas_succeeds = False
    with pytest.raises(ManagementError, match="changed during rotation") as error:
        await ports.use_case().rotate(PRESET, MATERIAL)
    assert error.value.kind == "conflict"
    assert ports.events == [
        ("read", PRESET), "protect", ("impact", PRESET), ("replace", PRESET, 7, CERTIFICATE, NOW), "rollback",
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize("authorization", [None, "bearer wltls_valid", "Bearer wltls_invalid"])
async def test_webhook_denial_never_validates_crypto_or_touches_rotation(authorization):
    ports = FakePorts()
    with pytest.raises(ManagementError, match="Invalid certificate update token") as error:
        await ports.use_case().webhook_update(PRESET, authorization, MATERIAL)
    assert error.value.kind == "invalid_token"
    assert [event[0] for event in ports.events] == ["read", "match"]


@pytest.mark.asyncio
async def test_webhook_authorizes_before_fresh_revision_and_token_roll_stores_digest_only():
    ports = FakePorts()
    await ports.use_case().webhook_update(PRESET, "Bearer wltls_valid", MATERIAL)
    assert ports.events[:4] == [
        ("read", PRESET), ("match", "wltls_valid", "synthetic-digest"), ("read", PRESET), "protect",
    ]
    ports.events.clear()
    assert await ports.use_case().roll_webhook_token(PRESET) == "wltls_one_time"
    assert ports.events == [
        ("read", PRESET), "new_token", ("digest", PRESET, "synthetic-token-digest"), "commit",
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("dependency", "events", "reason"),
    [
        ("classic", ["read", "classic"], "Unbind nodes"),
        ("blocks", ["read", "classic", "impact"], "Remove dependent protected TLS blocks"),
        ("agents", ["read", "classic", "impact", "agent_binding"], "Unbind autonomous Agents"),
        ("blazecore", ["read", "classic", "impact", "agent_binding", "blaze"], "Unbind BlazeCore profiles"),
    ],
)
async def test_delete_stops_at_first_live_dependency(dependency, events, reason):
    ports = FakePorts()
    setattr(ports, dependency, True)
    with pytest.raises(ManagementError, match=reason):
        await ports.use_case().delete(PRESET)
    assert [event[0] for event in ports.events] == events


@pytest_asyncio.fixture
async def certificate_db(monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    try:
        async with async_sessionmaker(engine)() as db:
            yield db
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_local_routes_replace_protected_key_and_expire_old_webhook_token(certificate_db):
    db = certificate_db
    first_cert, first_key = make_pair()
    second_cert, second_key = make_pair("renewed.invalid")
    created = await routes.create_tls_preset(
        routes.CertificateInput(name="  qa  ", certificate=first_cert, private_key=first_key), db=db,
    )
    preset_id = created["id"]
    old_token = (await routes.rotate_webhook_token(preset_id, db=db))["token"]
    rolled = await routes.rotate_webhook_token(preset_id, db=db)
    assert rolled["webhook_path"] == f"/api/tls-presets/{preset_id}/webhook"
    body = routes.CertificateRotation(certificate=second_cert, private_key=second_key)

    with pytest.raises(HTTPException) as denied:
        await routes.webhook_certificate_update(preset_id, body, f"Bearer {old_token}", db=db)
    assert denied.value.status_code == 401
    first_state = (await db.execute(select(tls_presets))).mappings().one()
    assert first_state["revision"] == 1
    assert decrypt_private_key(first_state["encrypted_private_key"]) == first_key

    rotated = await routes.webhook_certificate_update(preset_id, body, f"Bearer {rolled['token']}", db=db)
    assert rotated == {
        "revision": 2, "agent_count": 0, "dependent_block_count": 0,
        "dependent_blocks_runtime_state": "not_queued",
    }
    stored = (await db.execute(select(tls_presets))).mappings().one()
    assert stored["certificate_pem"] == second_cert
    assert decrypt_private_key(stored["encrypted_private_key"]) == second_key
    assert stored["webhook_token_hash"] == token_digest(rolled["token"])

    summaries = await routes.get_tls_presets(db=db)
    metadata = await routes.list_tls_preset_metadata(db=db)
    assert set(summaries[0]) == set(created)
    assert set(metadata[0]) == {"id", "name", "revision", "subject", "not_after"}
    assert summaries[0]["name"] == "qa"
    views = repr((created, summaries, metadata, rotated))
    for protected in (first_key, second_key, old_token, rolled["token"], stored["webhook_token_hash"]):
        assert protected not in views


@pytest.mark.asyncio
async def test_local_routes_rollback_duplicate_and_keep_missing_status(certificate_db):
    db = certificate_db
    cert, key = make_pair()
    first = await routes.create_tls_preset(
        routes.CertificateInput(name="one", certificate=cert, private_key=key), db=db,
    )
    second = await routes.create_tls_preset(
        routes.CertificateInput(name="two", certificate=cert, private_key=key), db=db,
    )
    with pytest.raises(HTTPException) as duplicate:
        await routes.rename_tls_preset(second["id"], routes.PresetRename(name=" one "), db=db)
    assert duplicate.value.status_code == 409
    assert [row["name"] for row in await routes.get_tls_presets(db=db)] == ["one", "two"]

    await routes.remove_tls_preset(first["id"], db=db)
    with pytest.raises(HTTPException) as missing:
        await routes.rotate_webhook_token(first["id"], db=db)
    assert missing.value.status_code == 404
    assert [row["name"] for row in await routes.get_tls_presets(db=db)] == ["two"]


@pytest.mark.asyncio
async def test_rotation_keeps_stopped_agent_and_existing_config_untouched(certificate_db):
    db = certificate_db
    cert, key = make_pair()
    preset = await routes.create_tls_preset(
        routes.CertificateInput(name="shared", certificate=cert, private_key=key), db=db,
    )
    agents = {
        status: (await create_classic_node(db=db))["node_uuid"] for status in ("running", "stopped")
    }
    config = {"inbounds": [{"tag": "synthetic"}], "outbounds": []}
    for status, node in agents.items():
        await db.execute(insert(node_agent_xray_desired).values(
            node_uuid=node, generation=2, applied_generation=2, action="deploy", image_version="local-fixture",
            runtime_status=status, config=config, updated_at=NOW,
        ))
        await db.execute(insert(agent_tls_bindings).values(node_uuid=node, inbound_tag="a", preset_id=preset["id"]))
    await db.execute(insert(agent_tls_bindings).values(
        node_uuid=agents["running"], inbound_tag="b", preset_id=preset["id"],
    ))
    await db.commit()

    outcome = await routes.rotate_certificate(
        preset["id"], routes.CertificateRotation(certificate=cert, private_key=key), db=db,
    )
    assert outcome["agent_count"] == 2  # Unique bound Nodes, including the intentionally stopped one.
    rows = (await db.execute(select(node_agent_xray_desired))).mappings()
    states = {row["node_uuid"]: row for row in rows}
    running, stopped = states[agents["running"]], states[agents["stopped"]]
    assert (running["generation"], running["runtime_status"], running["action"]) == (3, "pending", "reconfigure")
    assert (stopped["generation"], stopped["runtime_status"], stopped["action"]) == (2, "stopped", "deploy")
    assert running["config"] == stopped["config"] == config
