"""Synthetic HTTP and private compiler parity across two native saved configurations."""

import json
from contextlib import asynccontextmanager
from uuid import uuid4

import pytest
from cryptography.fernet import Fernet
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.blazecore_xhttp.adapters import XHTTPPublication, encode_xhttp_publications
from app.core_configs_catalog.adapters.document import encode_source
from app.core_configs_catalog.adapters.preset_bindings import compiled_saved_entries
from app.core_configs_catalog.adapters.repository import create_empty_saved, saved_row
from app.core_configs_catalog.domain import local_proxy_entry, managed_xhttp_entry
from app.core_configs_catalog.domain.reality import native_reality_entry
from app.core_preset_management.adapters.material import hydrate_core_preset_config
from app.db.base import Base, get_db
from app.db.models import (
    CoreConfig,
    CoreType,
    blazecore_saved_configs,
    node_agent_blazecore_desired,
    node_agent_xray_desired,
)
from app.models.admin import AdminDetails, AdminRoleData
from app.routers import composable_presets, core, core_presets, saved_core_configs
from app.routers.authentication import get_current
from tests.test_core_presets import core_example, fake_vless_pair, sample_private

_BLOCKS = "/api/composable-presets"
_XRAY_PRESETS = "/api/core-presets"
_BLAZE = "/api/core-configurations/blazecore"


def _app(sessions, actor):
    application = FastAPI()
    for module in (composable_presets, core_presets, saved_core_configs, core):
        application.include_router(module.router)

    async def db_override():
        async with sessions() as db:
            yield db

    application.dependency_overrides[get_db] = db_override
    application.dependency_overrides[get_current] = lambda: actor[0]
    return application


async def _observe_only(*_args):
    return None


@asynccontextmanager
async def _fixture(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    monkeypatch.setattr(core_presets, "_refresh_core", _observe_only)
    engine = create_async_engine(f"sqlite+aiosqlite:///{(tmp_path / 'portable.sqlite').as_posix()}")
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    actor = [AdminDetails(username="owner", role=AdminRoleData(is_owner=True))]
    application = _app(sessions, actor)
    try:
        async with engine.begin() as connection:
            await connection.run_sync(Base.metadata.create_all)
        async with AsyncClient(transport=ASGITransport(app=application), base_url="http://fixture") as client:
            yield client, sessions, actor
    finally:
        await engine.dispose()


async def _stored_ids(sessions, native, xray):
    async with sessions() as db:
        blaze = await create_empty_saved(db, "fixture-blaze", encode_source([native]))
        row = CoreConfig(name="fixture-xray", type=CoreType.xray, config=xray)
        db.add(row)
        await db.commit()
        return blaze["id"], row.id


def _resources(name):
    xray = core_example()
    xray["outbounds"] = [{"tag": "direct", "protocol": "freedom"}, {"tag": "block", "protocol": "blackhole"}]
    xray.pop("routing")
    if name == "reality":
        canonical = native_reality_entry(name="fixture", bind_host="127.0.0.1", port=32045,
                                         sni="example.org", destination="fixture.example:443", private_key=sample_private(),
                                         short_id="abcd", vless_user_id=str(uuid4()))
        return ({"private_key": sample_private(), "short_ids": ["aabb"]}, canonical, xray,
                "reality-in", "merge", "/protocol/reality_targets/0")
    if name == "vless":
        return (fake_vless_pair(), managed_xhttp_entry("fixture", "127.0.0.1", 32046, "/fixture"), xray,
                "encrypted-in", "replace", "/protocol/protocol/decryption")
    return ({"rules": [{"domains": ["unit.example"], "action": "reject"}]},
            local_proxy_entry("fixture", "socks", 32047, "ignored", "sealed"), xray, "__routing__", "replace", "/rules")


async def _assert_private(sessions, saved_id, core_id, material, native, family):
    async with sessions() as db:
        row = await saved_row(db, saved_id)
        compiled, = await compiled_saved_entries(db, row, document_v1=True)
        public = (await db.get(CoreConfig, core_id)).config
        hydrated = json.loads(await hydrate_core_preset_config(db, json.dumps(public), core_id))
        assert (await db.execute(select(node_agent_xray_desired))).first() is None
        assert (await db.execute(select(node_agent_blazecore_desired))).first() is None
    _assert_projection_values(material, native, family, compiled, public, hydrated)


def _assert_projection_values(material, native, family, compiled, public, hydrated):
    if family == "reality":
        assert material["private_key"] not in json.dumps(public)
        assert hydrated["inbounds"][0]["streamSettings"]["realitySettings"]["privateKey"] == material["private_key"]
        assert compiled["protocol"]["reality_targets"]["example.org"]["private_key"] == material["private_key"]
        assert compiled["protocol"]["reality_targets"]["example.org"]["dest"] == (
            native["protocol"]["reality_targets"]["example.org"]["dest"]
        )
    elif family == "vless":
        assert material["decryption"] not in json.dumps(public)
        assert hydrated["inbounds"][1]["settings"]["decryption"] == material["decryption"]
        assert compiled["protocol"]["protocol"]["decryption"] == material["decryption"]
    else:
        assert hydrated["routing"]["rules"][0]["domain"] == ["full:unit.example"]
        assert hydrated["routing"]["rules"][0]["outboundTag"] == "block"
        assert compiled["rules"][0] == {"conditions": {"domain": ["unit.example"]}, "action": "block"}
        assert compiled["rules"][-1] == native["rules"][-1]
    assert "waylanePresetId" not in json.dumps(hydrated)


async def _portable_block(client, family, material):
    dependency = await client.post(_BLOCKS, json={"name": "Source material", "kind": "fixture-values",
                                                  "engine": "any", "document": material})
    assert dependency.status_code == 201, dependency.text
    ref = f"%preset:block:{dependency.json()['id']}%"
    body = {"name": "Portable", "kind": f"shared.{family}", "engine": "any", "document": ref}
    portable = await client.post(_BLOCKS, json=body)
    assert portable.status_code == 201, portable.text
    return portable.json(), dependency.json(), body


async def _bind_xray(client, block, core_id, tag):
    body = {"block_id": block["id"], "expected_block_revision": 1, "name": "Pinned Xray"}
    projected = await client.post(_XRAY_PRESETS + "/from-reusable", json=body)
    assert projected.status_code == 201, projected.text
    result = projected.json()
    assert result["reusable_source"] == {"id": block["id"], "revision": 1}
    bind = {"core_id": core_id, "preset_id": result["id"], "inbound_tag": tag}
    assert (await client.post(_XRAY_PRESETS + "/bindings", json=bind)).status_code == 409
    fenced = {**bind, "expected_core_revision": 1}
    preview = await client.post(_XRAY_PRESETS + "/bindings/preview", json=fenced)
    assert preview.status_code == 200 and preview.json()["runtime_state"] == "not_queued", preview.text
    assert (await client.get(_XRAY_PRESETS + "/bindings")).json() == []
    response = await client.post(_XRAY_PRESETS + "/bindings", json=fenced)
    assert response.status_code == 200, response.text
    return projected


async def _bind_blaze(client, block, saved_id, mode, pointer):
    path = f"{_BLAZE}/{saved_id}/editor-document"
    body = {"expected_revision": 1, "preset_binding_changes": [
        {"operation": "preset_binding_attach", "block_id": block["id"], "expected_block_revision": 1,
         "pin": True, "insertion_mode": mode, "target_pointer": "/inbounds/fixture" + pointer},
    ]}
    preview = await client.post(path + "/preview", json=body)
    assert preview.status_code == 200 and preview.json()["revision"] == 1, preview.text
    assert (await client.get(f"{_BLAZE}/{saved_id}")).json()["revision"] == 1
    result = await client.put(path, json=body)
    assert result.status_code == 200 and result.json()["revision"] == 2, result.text
    assert (await client.put(path, json=body)).status_code == 409
    return preview, result


@pytest.mark.asyncio
@pytest.mark.parametrize("family", ("reality", "vless", "routing"))
async def test_same_protected_graph_projects_to_both_engines_without_runtime(tmp_path, monkeypatch, family):
    material, native, xray, tag, mode, pointer = _resources(family)
    async with _fixture(tmp_path, monkeypatch) as (client, sessions, _actor):
        saved_id, core_id = await _stored_ids(sessions, native, xray)
        block, dep, _body = await _portable_block(client, family, material)
        responses = [await _bind_xray(client, block, core_id, tag), *await _bind_blaze(client, block, saved_id, mode, pointer)]
        for field in ("private_key", "decryption"):
            if field in material:
                assert all(material[field] not in response.text for response in responses)
        await _assert_private(sessions, saved_id, core_id, material, native, family)
        impact = await client.get(f"{_BLOCKS}/{dep['id']}/impact")
        assert {item["id"] for item in impact.json()["dependent_cores"]} == {saved_id, str(core_id)}
        change = {"name": "Changed dep", "kind": "fixture-values", "engine": "any",
                  "expected_revision": 1, "document": material}
        assert (await client.put(f"{_BLOCKS}/{dep['id']}", json=change)).status_code == 409


@pytest.mark.asyncio
async def test_blaze_named_creation_remains_create_only_and_legacy_stays_unconverted(tmp_path, monkeypatch):
    async with _fixture(tmp_path, monkeypatch) as (client, sessions, actor):
        actor[0] = AdminDetails(username="creator", role=AdminRoleData(permissions={"cores": {"create": True}}))
        modern = await client.post(_BLAZE, json={"name": "Named v1", "editor_format": "json-v1"})
        legacy = await client.post(_BLAZE, json={"name": "Old client"})
        assert modern.status_code == legacy.status_code == 201
        assert modern.json()["editor_format"] == "json-v1" and "editor_format" not in legacy.json()
        identifier = modern.json()["id"]
        assert (await client.get(f"{_BLAZE}/{identifier}")).status_code == 403
        assert (await client.put(f"{_BLAZE}/{identifier}/editor-document", json={"expected_revision": 1})).status_code == 403
        actor[0] = AdminDetails(username="owner", role=AdminRoleData(is_owner=True))
        listing = await client.get(_BLAZE, params={"include_editor_format": True})
        formats = {item["name"]: item["editor_format"] for item in listing.json()["items"]}
        assert formats == {"Named v1": "json-v1", "Old client": "unsupported"}
        assert "encrypted_native_config" not in listing.text
        assert (await client.get(f"{_BLAZE}/{identifier}/protected-json")).json()["document"]["version"] == 1
        async with sessions() as db:
            assert (await db.execute(select(node_agent_blazecore_desired))).first() is None


@pytest.mark.asyncio
async def test_core_type_filter_and_legacy_metadata_are_server_owned(tmp_path, monkeypatch):
    async with _fixture(tmp_path, monkeypatch) as (client, sessions, _actor):
        async with sessions() as db:
            db.add_all([CoreConfig(name=kind.value, type=kind, config={"private": "synthetic-canary"})
                        for kind in (CoreType.xray, CoreType.wg, CoreType.singbox, CoreType.mtproto)])
            await db.commit()
        active = await client.get("/api/cores", params={"type": "xray", "limit": 4})
        assert active.status_code == 200 and [item["type"] for item in active.json()["cores"]] == ["xray"]
        for retired_or_invalid in ("wg", "invalid"):
            denied = await client.get("/api/cores", params={"type": retired_or_invalid})
            assert denied.status_code == 422
        page = await client.get("/api/cores/legacy", params={"limit": 1})
        assert page.status_code == 200 and page.json()["total"] == 3 and len(page.json()["cores"]) == 1
        listing = await client.get("/api/cores/legacy", params={"limit": 3})
        assert listing.status_code == 200
        assert {item["type"] for item in listing.json()["cores"]} == {"wg", "singbox", "mtproto"}
        assert "synthetic-canary" not in listing.text
        assert all(set(item) == {"id", "name", "type"} for item in listing.json()["cores"])



async def _different_vless_publication(sessions, saved_id, material):
    public = XHTTPPublication(
        name="fixture", public_host="edge.example", public_port=443, tls_sni="edge.example",
        http_host="edge.example", ingress_owner="fixture", client_encryption=material["encryption"] + ".different",
    )
    async with sessions() as db:
        await db.execute(update(blazecore_saved_configs).where(blazecore_saved_configs.c.id == saved_id)
                         .values(encrypted_xhttp_publications=encode_xhttp_publications([public])))
        await db.commit()


@pytest.mark.asyncio
async def test_blaze_projection_never_overwrites_public_client_pair(tmp_path, monkeypatch):
    material, native, xray, _tag, mode, pointer = _resources("vless")
    native["protocol"]["protocol"]["decryption"] = material["decryption"]
    async with _fixture(tmp_path, monkeypatch) as (client, sessions, _actor):
        saved_id, _ = await _stored_ids(sessions, native, xray)
        await _different_vless_publication(sessions, saved_id, material)
        block, _dep, _body = await _portable_block(client, "vless", material)
        path = f"{_BLAZE}/{saved_id}/preset-bindings/preview"
        result = await client.post(path, json={"expected_revision": 1, "block_id": block["id"],
                                              "expected_block_revision": 1, "insertion_mode": mode,
                                              "target_pointer": "/inbounds/fixture" + pointer, "pin": True})
        assert result.status_code == 409 and "public XHTTP client" in result.json()["detail"]
        assert "mlkem768" not in result.text
        assert (await client.get(f"{_BLAZE}/{saved_id}")).json()["revision"] == 1


@pytest.mark.asyncio
async def test_unbound_xray_projection_fails_closed_after_nested_material_changes(tmp_path, monkeypatch):
    material, native, xray, tag, *_ = _resources("routing")
    async with _fixture(tmp_path, monkeypatch) as (client, sessions, _actor):
        _saved, core_id = await _stored_ids(sessions, native, xray)
        block, dep, _body = await _portable_block(client, "routing", material)
        projection = await client.post(_XRAY_PRESETS + "/from-reusable",
                                       json={"block_id": block["id"], "expected_block_revision": 1, "name": "Pinned"})
        assert projection.status_code == 201, projection.text
        changed = {"name": "New source", "kind": "fixture-values", "engine": "any", "expected_revision": 1,
                   "document": {"rules": [{"domains": ["changed.example"], "action": "reject"}]}}
        edited = await client.put(f"{_BLOCKS}/{dep['id']}", json=changed)
        assert edited.status_code == 200 and edited.json()["revision"] == 2
        body = {"core_id": core_id, "preset_id": projection.json()["id"], "inbound_tag": tag, "expected_core_revision": 1}
        rejection = await client.post(_XRAY_PRESETS + "/bindings/preview", json=body)
        assert rejection.status_code == 409 and "dependencies changed" in rejection.json()["detail"]
        assert (await client.get(_XRAY_PRESETS + "/bindings")).json() == []
