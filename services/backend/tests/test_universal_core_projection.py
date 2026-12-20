"""Shared editing keeps the original document and projects only usable listeners."""

import base64
from copy import deepcopy
from uuid import UUID, uuid4

import pytest
import pytest_asyncio
from cryptography.fernet import Fernet
from sqlalchemy import insert, select, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.composable_presets import adapters as presets
from app.core_catalog_bindings.adapters import attach
from app.core_configs_catalog.adapters.document import encode_source
from app.core_configs_catalog.adapters.inbound_options import host_sources, shared_inbound_names
from app.core_configs_catalog.adapters.repository import create_empty_saved, saved_row, write_native_document
from app.core_configs_catalog.adapters.xray_document import annotate_compatibility, shared_profile
from app.core_configs_catalog.adapters.xray_protection import protect_document, restore_document, wire_document
from app.core_configs_catalog.domain import managed_xhttp_entry
from app.core_configs_catalog.domain.portable import project_xray
from app.core_configs_catalog.domain.reality import native_reality_entry
from app.core_configs_catalog.domain.wireguard import new_wg_listener
from app.db.base import Base
from app.db.models import node_agent_registrations as registrations, node_agent_xray_desired as xray
from app.db.tls import tls_presets
from app.host_rendering.adapters import runtime
from app.host_rendering.adapters.inbounds import host_inbounds
from app.routers.node_registry import (
    SharedDocumentDeployInput,
    _validate_editor_xray,
    create_classic_node,
    deploy_shared_document,
)
from app.tls_material.adapters.pems import validate_certificate_pair
from app.tls_material.adapters.vault import encrypt_private_key
from app.xray_admission_projection.adapters import managed_inbound_tags
from app.xray_control.domain import Deploy
from app.xray_resources.adapters import materialize_node_xray_config
from tests.test_saved_blazecore_tls_pair_bindings import make_tls_pair, tls_listener
from tests.test_server_core_selection import confirm_xray_installation, member


def reality():
    return native_reality_entry(
        name="shared", bind_host="127.0.0.1", port=34443, sni="example.org", destination="example.org:443",
        private_key=base64.urlsafe_b64encode(b"a" * 32).decode().rstrip("="), short_id="0102", managed_users=True,
    )


def amnezia():
    return new_wg_listener(
        name="office", bind_host="127.0.0.1", port=34444,
        private_key=base64.b64encode(b"b" * 32).decode(), address="10.0.0.1/24",
        peer_public_key=base64.b64encode(b"c" * 32).decode(), peer_allowed_ip="10.0.0.2/32", mtu=1420,
        amnezia={"version": "3.1", "s1": 10, "s2": 14, "h1": 10, "h2": 11, "h3": 12, "h4": 13},
    )


def test_standard_wireguard_preserves_peers_and_protects_node_material(monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    entries = [reality(), amnezia()]
    original = deepcopy(entries)
    result = project_xray(entries, limit=2)
    assert entries == original
    assert result.warnings == ({"code": "amnezia", "name": "office"},)
    wg = result.config["inbounds"][1]
    assert wg["protocol"] == "wireguard" and "amnezia" not in wg["settings"]
    assert wg["settings"]["peers"][0]["allowedIPs"] == ["10.0.0.2/32"]
    public = protect_document("node", result.config)
    assert "privateKey" not in str(public) and "secretKey" not in str(public) and "example.org" not in str(public)
    assert restore_document("node", public) == result.config
    with pytest.raises(ValueError, match="protected"):
        restore_document("other", public)


def test_static_identity_never_becomes_a_group_slot(monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    entry = reality()
    leaf = entry["protocol"]["reality_targets"]["example.org"]["protocol"]
    del leaf["managed_users"]
    leaf["user_id"] = str(uuid4())
    config = project_xray([entry], limit=1).config
    public = protect_document("node", config)
    assert leaf["user_id"] not in str(public)
    assert "clients" not in public["inbounds"][0]["settings"]
    assert restore_document("node", public)["inbounds"][0]["settings"]["clients"] == [{"id": leaf["user_id"]}]


@pytest_asyncio.fixture
async def catalog(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'catalog.db'}")
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        async with async_sessionmaker(engine, expire_on_commit=False)() as db:
            yield db
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_partial_deployment_respects_groups_and_hides_omitted_hosts(catalog):
    db = catalog
    node = (await create_classic_node(db=db, _=object()))["node_uuid"]
    await db.execute(update(registrations).values(capabilities=["xray.protobuf.binary"]))
    excluded = managed_xhttp_entry("excluded", "127.0.0.1", 34445, "/excluded")
    excluded["rules"].insert(0, {"conditions": {"domain_keyword": ["blocked"]}, "action": "block", "no_resolve": True})
    record = await create_empty_saved(db, "Shared", encode_source([reality(), amnezia(), excluded]))
    report = dict(record)
    await annotate_compatibility(db, [report])
    assert report["xray_compatible"]
    assert report["xray_warnings"] == [{"code": "amnezia", "name": "office"}, {"code": "routing", "name": "excluded"}]
    await confirm_xray_installation(db, node, record)
    request = SharedDocumentDeployInput(config_id=record["id"], expected_revision=1, expected_generation=1)
    await deploy_shared_document(UUID(node), request, db=db, _=object(), __=object())
    assert await managed_inbound_tags(db, node) == ["shared"]
    assert {source.tag for source in await host_sources(db)} == {"shared"}
    assert set(await host_inbounds(db)) == {"shared"}
    sub, _ = await member(db, "shared")
    await db.commit()
    stored = await db.scalar(select(xray.c.config))
    assert "privateKey" not in str(stored)
    wire = await materialize_node_xray_config(db, node, {"config": stored, "source_core_id": None})
    listener, wg = wire["inbounds"]
    assert listener["settings"]["clients"][0]["email"] == str(sub.uuid)
    assert listener["streamSettings"]["realitySettings"]["shortIds"] == ["0102"]
    assert "clients" not in wg["settings"]


@pytest.mark.asyncio
async def test_shared_tls_reference_tracks_rotation_without_storing_pems(catalog):
    db = catalog
    tls_id = str(uuid4())
    cert, key = make_tls_pair("alpha.private.example")
    await db.execute(insert(tls_presets).values(
        id=tls_id, name="shared-tls", certificate_pem=cert, encrypted_private_key=encrypt_private_key(key),
        **validate_certificate_pair(cert, key),
    ))
    await db.commit()
    block = await presets.ensure_tls_pair_block(db, tls_id)
    entry = tls_listener()
    del entry["protocol"]["tls_targets"]["zeta.private.example"]
    record = await create_empty_saved(db, "TLS", encode_source([entry]))
    await attach(db, record["id"], 1, block["id"], 1, pin=True, insertion_mode="merge",
                 target_pointer="/inbounds/private-tls-listener/protocol/tls_targets/0")
    profile = await shared_profile(db, Deploy("node", record["id"], 1, None, 2), _validate_editor_xray)
    public = profile.public_config
    assert tls_id in str(public) and "BEGIN" not in str(public) and "synthetic-password" not in str(public)
    rotated, private = make_tls_pair("alpha.private.example")
    await db.execute(update(tls_presets).values(
        certificate_pem=rotated, encrypted_private_key=encrypt_private_key(private),
        revision=2, **validate_certificate_pair(rotated, private),
    ))
    await db.commit()
    inbound, = (await wire_document(db, "node", public))["inbounds"]
    assert inbound["settings"]["clients"] == [{"password": "synthetic-password"}]
    pair, = inbound["streamSettings"]["tlsSettings"]["certificates"]
    assert pair == {"certificate": rotated.splitlines(), "key": private.splitlines()}


@pytest.mark.asyncio
async def test_group_picker_includes_managed_presets_before_deployment(catalog):
    db = catalog
    record = await create_empty_saved(db, "Preset", encode_source([]))
    block = await presets.create_block(db, engine="blazecore", kind="native.listener",
                                       name="Reusable", document=managed_xhttp_entry("web", "127.0.0.1", 30900, "/web"))
    await attach(db, record["id"], 1, block["id"], 1, pin=False)
    assert await shared_inbound_names(db) == {"web"}
    report = {"id": record["id"], "revision": 2}
    await annotate_compatibility(db, [report])
    assert report["xray_compatible"] and not report["xray_warnings"]
    assert not await host_inbounds(db)


@pytest.mark.asyncio
async def test_cached_and_cold_feeds_use_assigned_path_until_apply(catalog, monkeypatch):
    db = catalog
    node = (await create_classic_node(db=db, _=object()))["node_uuid"]
    await db.execute(update(registrations).values(capabilities=["xray.protobuf.binary"]))
    entry = managed_xhttp_entry("web", "127.0.0.1", 34445, "/original")
    record = await create_empty_saved(db, "Shared", encode_source([entry]))
    await confirm_xray_installation(db, node, record)
    request = SharedDocumentDeployInput(config_id=record["id"], expected_revision=1, expected_generation=1)
    await deploy_shared_document(UUID(node), request, db=db, _=object(), __=object())
    manager = runtime.HostManager()

    async def hosts(_db):
        return [1]

    async def project(_db, _hosts, inbounds):
        return [(1, inbounds["web"]["path"])], []

    monkeypatch.setattr(runtime, "get_hosts", hosts)
    monkeypatch.setattr(manager, "_project_batch", project)
    await manager.ensure_catalog(db)
    assert manager._hosts[1] == "/original"
    entry["protocol"]["path"] = "/draft"
    await write_native_document(db, await saved_row(db, record["id"]), [entry], document_v1=True)
    await manager.ensure_catalog(db)
    assert manager._hosts[1] == "/original"
    assert (await host_inbounds(db))["web"]["path"] == "/original"
    await db.execute(update(xray).values(applied_generation=2, runtime_status="running"))
    await db.commit()
    request = request.model_copy(update={"expected_generation": 2, "expected_revision": 2})
    await deploy_shared_document(UUID(node), request, db=db, _=object(), __=object())
    await manager.ensure_catalog(db)
    assert manager._hosts[1] == "/draft"
