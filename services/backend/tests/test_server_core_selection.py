"""Switching engines must wait for an explicit, current stop report on the same node."""

import asyncio
from datetime import UTC, datetime
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from cryptography.fernet import Fernet
from fastapi import HTTPException
from google.protobuf.json_format import MessageToDict
from sqlalchemy import insert, select, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.blazecore_control.adapters import SQLBlazeState
from app.blazecore_control.domain import StateConflict as BlazeConflict
from app.blazecore_usage.adapters import BlazeAccessReport
from app.core_configs_catalog.adapters.document import encode_source
from app.core_configs_catalog.adapters.inbound_options import shared_inbound_names
from app.core_configs_catalog.adapters.repository import create_empty_saved, delete_unassigned
from app.core_configs_catalog.adapters.scoped_grants import requires_scopes, scoped_grants, scoped_request
from app.core_configs_catalog.adapters.server_assignments import server_assignments
from app.core_configs_catalog.adapters.xray_document import annotate_compatibility
from app.core_configs_catalog.domain import managed_xhttp_entry
from app.core_configs_catalog.domain.portable import project_xray
from app.db.base import Base
from app.db.core_occupancy import core_slot_available
from app.db.models import (
    Group,
    ProxyInbound,
    Subscription,
    SubscriptionStatus,
    inbounds_groups_association,
    node_agent_blazecore_desired as blaze,
    node_agent_registrations,
    node_agent_xray_desired as xray,
    subscriptions_groups_association,
)
from app.node_binary_transport import adapters as control
from app.routers.node_registry import SharedDocumentDeployInput, create_classic_node, deploy_shared_document
from app.routers.saved_core_configs import blazecore_config_assignments
from app.xray_admission_projection.adapters import inject_managed_subscriptions, managed_inbound_tags
from app.xray_control.adapters import SQLControlState
from app.xray_control.domain import Change, Current, StateConflict as XrayConflict, check_desired_change


async def assert_blocked(db, node, starting_xray):
    queued = SimpleNamespace(action="deploy", node=node)
    if starting_xray:
        with pytest.raises(XrayConflict, match="BlazeCore"):
            await SQLControlState(db).write_and_commit(node, queued, expected_generation=None)
    else:
        with pytest.raises(BlazeConflict, match="Xray"):
            await SQLBlazeState(db).write_desired(queued, 1, exists=False)


async def check_switch(db, starting_xray):
    node = (await create_classic_node(db=db, _=object()))["node_uuid"]
    table = blaze if starting_xray else xray
    now = datetime.now(UTC)
    extra = {} if starting_xray else {"image_version": "test"}
    assert await core_slot_available(db, node, starting_xray=starting_xray)
    await db.execute(table.insert().values(node_uuid=node, generation=3, action="deploy", updated_at=now, **extra))
    assert (await server_assignments(db))[0]["engine"] == ("blazecore" if starting_xray else "xray")
    for patch in ({}, {"runtime_status": "stopped", "applied_generation": 3, "reported_at": now},
                  {"action": "stop", "applied_generation": 2}, {"applied_generation": 3, "reported_at": None},
                  {"runtime_status": "error", "reported_at": now}):
        if patch:
            await db.execute(update(table).where(table.c.node_uuid == node).values(**patch))
        await assert_blocked(db, node, starting_xray)
    await db.execute(update(table).where(table.c.node_uuid == node).values(runtime_status="stopped"))
    assert await core_slot_available(db, node, starting_xray=starting_xray)


@pytest.mark.parametrize("starting_xray", [True, False])
def test_one_confirmed_engine(tmp_path, starting_xray):
    async def run():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path}/selection.db")
        try:
            async with engine.begin() as conn:
                await conn.run_sync(Base.metadata.create_all)
            async with async_sessionmaker(engine, expire_on_commit=False)() as db:
                await check_switch(db, starting_xray)
        finally:
            await engine.dispose()

    asyncio.run(run())


@pytest.mark.parametrize("status", ["running", "disabled"])
def test_stop_cannot_interrupt_a_newer_generation(status):
    request = Change("node", "stop", 2, None, None)
    with pytest.raises(XrayConflict, match="generation"):
        check_desired_change(request, Current(3, status, "fixture", None))
    check_desired_change(request, Current(2, status, "fixture", None))


def listeners():
    return [managed_xhttp_entry(tag, "127.0.0.1", port, "/" + tag) for tag, port in (("red", 8080), ("blue", 8081))]


def test_portable_routes_are_preserved_or_rejected_whole():
    entries = listeners()
    entries[1]["rules"][0] = {"conditions": {"any_destination": True}, "action": "block"}
    config = project_xray(entries, limit=2).config
    assert [item["outboundTag"] for item in config["routing"]["rules"]] == ["direct", "block"]
    assert config["outbounds"][0]["protocol"] == "blackhole"
    assert all(rule["network"] == "tcp" for rule in config["routing"]["rules"])
    assert config["inbounds"][1]["streamSettings"]["xhttpSettings"]["path"] == "/blue"
    assert all(not inbound["settings"]["clients"] for inbound in config["inbounds"])
    with pytest.raises(ValueError):
        project_xray(entries, limit=1)
    entries[0]["rules"][0]["anti_dpi"] = True
    partial = project_xray(entries, limit=2)
    assert partial.warnings == ({"code": "routing", "name": "red"},)
    assert [item["tag"] for item in partial.config["inbounds"]] == ["blue"]
    assert project_xray(entries[:1], limit=2).config is None


async def document_inventory(db, record):
    result = await blazecore_config_assignments(UUID(record["id"]), db=db, include_xray=True, _=object(), __=object())
    return result["xray"]


async def confirm_xray_installation(db, node, record):
    request = SharedDocumentDeployInput(config_id=record["id"], expected_revision=1, expected_generation=0)
    with pytest.raises(HTTPException) as absent:
        await deploy_shared_document(UUID(node), request, db=db, _=object(), __=object())
    assert absent.value.status_code == 409
    await db.rollback()
    now = datetime.now(UTC)
    await db.execute(insert(xray).values(node_uuid=node, generation=1, action="install", image_version="26.11.9",
                                        updated_at=now, runtime_status="running", applied_generation=0, reported_at=now))
    await db.commit()
    assert (await document_inventory(db, record))["nodes"] == []
    with pytest.raises(HTTPException) as unconfirmed:
        await deploy_shared_document(UUID(node), request.model_copy(update={"expected_generation": 1}),
                                     db=db, _=object(), __=object())
    assert unconfirmed.value.status_code == 409
    await db.rollback()
    await db.execute(update(xray).where(xray.c.node_uuid == node).values(applied_generation=1))
    await db.commit()


async def deploy_document(db):
    node = (await create_classic_node(db=db, _=object()))["node_uuid"]
    await db.execute(update(node_agent_registrations).where(node_agent_registrations.c.node_uuid == node)
                     .values(capabilities=["xray.protobuf.binary"]))
    record = await create_empty_saved(db, "Shared", encode_source(listeners()))
    blank = await create_empty_saved(db, "Blank", encode_source([]))
    items = [dict(record), dict(blank)]
    await annotate_compatibility(db, items)
    assert [item["xray_compatible"] for item in items] == [True, False]
    await confirm_xray_installation(db, node, record)
    available = await document_inventory(db, record)
    assert available["compatible"] and available["nodes"][0]["source_revision"] is None
    assert (await document_inventory(db, blank))["nodes"] == []
    request = SharedDocumentDeployInput(config_id=record["id"], expected_revision=2, expected_generation=1)
    with pytest.raises(HTTPException) as stale:
        await deploy_shared_document(UUID(node), request, db=db, _=object(), __=object())
    assert stale.value.status_code == 409
    await db.rollback()
    request = request.model_copy(update={"expected_revision": 1})
    await deploy_shared_document(UUID(node), request, db=db, _=object(), __=object())
    row, = await server_assignments(db)
    assert row["engine"] == "xray" and row["name"] == "Shared" and row["config_id"] == record["id"]
    assigned, = (await document_inventory(db, record))["nodes"]
    assert assigned["node_uuid"] == node and assigned["source_revision"] == 1 and not assigned["ready"]
    assert await managed_inbound_tags(db, node) == ["blue", "red"]
    assert await delete_unassigned(db, record["id"], 1) == "assigned"
    await verify_memberships(db, node, record)


def test_shared_document_deployment(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def run():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path}/shared.db")
        try:
            async with engine.begin() as conn:
                await conn.run_sync(Base.metadata.create_all)
            async with async_sessionmaker(engine, expire_on_commit=False)() as db:
                await deploy_document(db)
        finally:
            await engine.dispose()

    asyncio.run(run())


async def member(db, tag):
    group = Group(name=tag, inbounds=[])
    sub = Subscription(entitlement="active", status=SubscriptionStatus.active,
                       proxy_settings={"vless": {"id": str(uuid4())}})
    db.add_all([group, sub])
    await db.flush()
    inbound = await db.scalar(select(ProxyInbound.id).where(ProxyInbound.tag == tag))
    await db.execute(insert(inbounds_groups_association).values(inbound_id=inbound, group_id=group.id))
    await db.execute(insert(subscriptions_groups_association).values(subscription_uuid=sub.uuid, groups_id=group.id))
    return sub, group


async def verify_memberships(db, node, record):
    assert await shared_inbound_names(db) == {"red", "blue"}
    red, group = await member(db, "red")
    blue, _ = await member(db, "blue")
    await db.commit()
    profile = {"source_config_id": record["id"], "ports": {}, "encrypted_native_config": encode_source(listeners())}
    baseline = await db.scalar(select(xray.c.config).where(xray.c.node_uuid == node))
    config = await inject_managed_subscriptions(db, node, baseline)
    now = datetime.now(UTC)
    grants = await scoped_grants(db, profile, {"red", "blue"}, now)
    for inbound, sub in zip(config["inbounds"], [red, blue], strict=True):
        assert [c["email"] for c in inbound["settings"]["clients"]] == [str(sub.uuid)]
        assert [g["subscription_uuid"] for g in grants[inbound["tag"]]] == [str(sub.uuid)]
    assert await scoped_grants(db, profile, {"forged"}, now) == {"forged": []}
    from unittest.mock import AsyncMock, patch
    billing = AsyncMock(return_value=SimpleNamespace(enabled=True))
    with patch("app.core_configs_catalog.adapters.scoped_grants.read_blazecore_traffic_accounting", billing):
        assert await scoped_grants(db, profile, {"red", "blue"}, now) == {"red": [], "blue": []}
    group.is_disabled = True
    await db.commit()
    renewed = await scoped_grants(db, profile, {"red", "blue"}, now)
    assert renewed["red"] == [] and renewed["blue"] == grants["blue"]


def test_binary_scope_revision_is_independent_for_each_inbound():
    async def run():
        session = control.AgentBinarySession(str(uuid4()), "fixture")
        report = BlazeAccessReport.model_validate({
            "epoch": str(uuid4()), "revision": "0", "runtime_generation": "7", "subjects": [],
            "scopes": {"red": {"revision": "9", "active": 1}, "blue": {"revision": "5", "active": 1}},
        })
        await session._send_scope(3, report, "red", [], "2")
        await session._send_scope(3, report, "blue", [], "2")
        first, second = [MessageToDict(session.outgoing.get_nowait().payload) for _ in range(2)]
        assert (first["inbound"], first["revision"]) == ("red", "9")
        assert (second["inbound"], second["revision"]) == ("blue", "5")
        assert first["sync_id"] != second["sync_id"]
        assert first["runtime_generation"] == "7" and first["profile_revision"] == "2"
        assert first["grants"] == second["grants"] == []

    asyncio.run(run())


@pytest.mark.postgres
@pytest.mark.asyncio
async def test_shared_document_postgres(postgres_engine, postgres_sessions, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    async with postgres_engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    async with postgres_sessions() as db:
        await deploy_document(db)


def test_single_listener_requires_tagged_process(monkeypatch):
    from app.core_configs_catalog.adapters.document import read_source
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    ciphertext = encode_source(listeners()[:1])
    assert scoped_request(read_source(ciphertext))
    assert requires_scopes({"source_config_id": "id", "encrypted_native_config": ciphertext})
    assert requires_scopes({"source_config_id": "id", "encrypted_native_config": "unreadable"})


@pytest.mark.asyncio
async def test_shorter_scope_lease_is_sent_without_renewal_delay():
    session = control.AgentBinarySession(str(uuid4()), "fixture")
    report = BlazeAccessReport.model_validate({
        "epoch": str(uuid4()), "revision": "0", "runtime_generation": "7", "subjects": [],
        "scopes": {"red": {"revision": "9", "active": 1}},
    })
    grant = {"subscription_uuid": str(uuid4()), "credential_uuid": str(uuid4()), "expires_at": "110"}
    await session._send_scope(3, report, "red", [grant], "2")
    first = MessageToDict(session.outgoing.get_nowait().payload)
    report.scopes["red"].applied_sync_id = UUID(first["sync_id"])
    grant["expires_at"] = "111"
    await session._send_scope(3, report, "red", [grant], "2")
    assert session.outgoing.empty()
    grant["expires_at"] = "105"
    await session._send_scope(3, report, "red", [grant], "2")
    assert MessageToDict(session.outgoing.get_nowait().payload)["grants"] == [grant]

def test_editor_exposes_managed_inbounds_before_installation(tmp_path, monkeypatch):
    from app.routers import group, saved_core_configs
    from tests.node_registry_fixture import node_http

    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    monkeypatch.setattr(group, "emit_group_creation", lambda *_: None)
    root = "/api/core-configurations/blazecore"
    changes = [
        {"operation": "xhttp_create", "name": tag, "bind_host": "127.0.0.1", "port": port, "path": "/" + tag}
        for tag, port in (("red", 8080), ("blue", 8081))
    ]
    body = {"name": "Shared", "expected_revision": 1, "inbound_changes": changes}

    async def run():
        actor = SimpleNamespace(is_owner=True, username="fixture", id=1)
        async with node_http(tmp_path, extra_routers=[saved_core_configs.router, group.router], actor=actor) as client:
            preview = root + "/new/editor-document/preview"
            for bad in ("not/valid", "x" * 65, "waylane-reserved", "_red"):
                invalid = {**body, "inbound_changes": [{**changes[0], "name": bad}]}
                assert (await client.post(preview, json=invalid)).status_code == 422
            proposed = await client.post(preview, json=body)
            assert proposed.status_code == 200 and proposed.json()["native_summary"]["listener_count"] == 2
            assert {"xray_compatible", "xray_warnings"}.isdisjoint(proposed.json())
            created = await client.post(root + "/new/editor-document", json=body)
            assert created.status_code == 201
            path = root + "/" + created.json()["id"]
            assert {"xray_compatible", "xray_warnings"}.isdisjoint((await client.get(path)).json())
            assert (await client.get(path + "?compatibility=true")).json()["xray_compatible"]
            catalog = (await client.get(root + "/catalog-page?compatibility=true")).json()
            assert catalog["items"][0]["xray_compatible"]
            assert (await client.get(path + "/assignments?include_xray=true")).json()["xray"]["nodes"] == []
            assert (await client.get("/api/groups/inbound-options")).json() == ["blue", "red"]
            for tag in ("red", "blue"):
                group_response = await client.post("/api/group", json={"name": tag, "inbound_tags": [tag]})
                assert group_response.status_code == 201 and group_response.json()["inbound_tags"] == [tag]

    asyncio.run(run())
