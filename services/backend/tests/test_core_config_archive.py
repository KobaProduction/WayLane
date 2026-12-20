"""Catalog archive contracts use isolated databases and synthetic subscriptions."""

import importlib
from datetime import UTC, datetime
from uuid import uuid4

import pytest
from alembic.migration import MigrationContext
from alembic.operations import Operations
from cryptography.fernet import Fernet
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import create_engine, insert, select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core_catalog_records.adapters import read_catalog_page
from app.core_catalog_records.domain import CatalogPageQuery
from app.core_configs_catalog.adapters.archive import (
    archive_allowed,
    archived_document,
    archived_page,
    change_archive,
    set_host_visibility,
)
from app.core_configs_catalog.adapters.document import encode_source
from app.core_configs_catalog.adapters.inbound_options import host_sources, shared_inbound_names
from app.core_configs_catalog.adapters.repository import assignment_source, create_empty_saved, list_saved, rename_saved
from app.core_configs_catalog.domain import managed_xhttp_entry
from app.db.base import Base, get_db
from app.db.crud.core import (
    CoreRevisionConflict,
    get_core_configs,
    get_cores_simple,
    lock_deletion_selection,
    remove_cores,
)
from app.db.editor_history import remember
from app.db.models import (
    CoreConfig,
    Group,
    ProxyHost,
    ProxyInbound,
    Subscription,
    SubscriptionStatus,
    core_editor_history as history,
    node_agent_blazecore_desired as blaze,
    node_agent_blazecore_groups as node_groups,
    node_agent_blazecore_profiles as profiles,
    node_agent_registrations as registrations,
    node_agent_xray_desired as desired,
    node_agent_xray_managed_inbounds as managed,
    node_xray_document_sources as sources,
)
from app.host_rendering.adapters.inbounds import configuration_host_counts, host_inbounds
from app.models.admin import AdminDetails, AdminRoleData
from app.models.core import CoreListQuery, CoreSimpleListQuery
from app.routers.authentication import get_current
from app.routers.core import router


@pytest.fixture(autouse=True)
def vault(monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())


async def _seed(engine):
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    async with sessions() as db:
        core = CoreConfig(name="West", config={"inbounds": [{"tag": "shared"}]})
        db.add(core)
        entry = managed_xhttp_entry("shared", "127.0.0.1", 32046, "/fixture")
        saved = await create_empty_saved(db, "East", encode_source([entry]))
        return sessions, str(core.id), saved["id"]


async def _membership(db, tag):
    group = Group(name="test", inbounds=[ProxyInbound(tag=tag)], is_disabled=True)
    group.subscriptions.append(Subscription(status=SubscriptionStatus.disabled))
    db.add(group)
    await db.commit()
    return group.id


async def _round_trip(engine):
    sessions, numeric, saved = await _seed(engine)
    async with sessions() as db:
        for kind, identifier in (("xray", numeric), ("blazecore", saved)):
            assert await archive_allowed(db, kind, identifier)
            assert await change_archive(db, kind, identifier, True) == "ok"
        assert not await list_saved(db)
        assert not (await read_catalog_page(db, CatalogPageQuery(10)))["items"]
        assert not (await get_cores_simple(db, CoreSimpleListQuery()))[0]
        assert not (await get_core_configs(db, CoreListQuery(), catalog_only=True))[0]
        assert len((await get_core_configs(db, CoreListQuery()))[0]) == 1
        page = await archived_page(db, 0, 1)
        assert page["next_offset"] == 1
        rows = page["items"] + (await archived_page(db, 1, 1))["items"]
        assert {item["id"] for item in rows} == {numeric, saved}
        for item in rows:
            assert set(item) == {"id", "engine", "name", "archived_at", "revision"}
            assert await change_archive(db, item["engine"], item["id"], False) == "ok"
        assert (await list_saved(db))[0]["revision"] == 1
        assert (await get_cores_simple(db, CoreSimpleListQuery()))[1] == 1
        await _membership(db, "shared")
        for kind, identifier in (("xray", numeric), ("blazecore", saved)):
            assert not await archive_allowed(db, kind, identifier)
            assert await change_archive(db, kind, identifier, True) == "linked"
        assert not (await archived_page(db, 0, 10))["items"]


@pytest.mark.asyncio
async def test_archive_round_trip_and_disabled_membership(tmp_path):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'archive.db'}")
    try:
        await _round_trip(engine)
    finally:
        await engine.dispose()


@pytest.mark.postgres
@pytest.mark.asyncio
async def test_archive_postgres(postgres_engine):
    await _round_trip(postgres_engine)


@pytest.mark.asyncio
async def test_assignment_alone_is_allowed_but_a_node_group_with_users_blocks_archive(tmp_path):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'node.db'}")
    try:
        sessions, _, saved = await _seed(engine)
        node, now = str(uuid4()), datetime.now(UTC)
        async with sessions() as db:
            group_id = await _membership(db, "unrelated")
            await db.execute(insert(registrations).values(node_uuid=node, display_name="Test", secret_hash="synthetic",
                             status="approved", agent_version="test", capabilities=[], created_at=now))
            await db.execute(insert(profiles).values(node_uuid=node, generation=2, revision=1, ports={},
                             source_config_id=saved, updated_at=now))
            await db.commit()
            assert await archive_allowed(db, "blazecore", saved)
            await db.execute(insert(node_groups).values(node_uuid=node, generation=2, group_id=group_id))
            await db.commit()
            assert await change_archive(db, "blazecore", saved, True) == "linked"
            assert await db.scalar(select(profiles.c.source_config_id)) == saved
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_visible_sources_follow_node_bindings_and_archive(tmp_path):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'sources.db'}")
    try:
        await _check_sources(engine)
    finally:
        await engine.dispose()


@pytest.mark.postgres
@pytest.mark.asyncio
async def test_visible_sources_postgres(postgres_engine):
    await _check_sources(postgres_engine)


async def _check_sources(engine):
    sessions, numeric, saved = await _seed(engine)
    node, now = str(uuid4()), datetime.now(UTC)
    async with sessions() as db:
        assert not await host_sources(db)
        assert await shared_inbound_names(db) == {"shared"}
        assert await set_host_visibility(db, "blazecore", saved, True)
        assert (await host_inbounds(db))["shared"]["protocol"] == "vless"
        assert await set_host_visibility(db, "blazecore", saved, False)
        assert not await host_inbounds(db)
        source = await assignment_source(db, saved)
        await db.execute(insert(registrations).values(node_uuid=node, display_name="Test", secret_hash="synthetic",
                         status="approved", agent_version="test", capabilities=[], created_at=now))
        await db.execute(insert(blaze).values(node_uuid=node, action="deploy", generation=1, updated_at=now))
        await db.execute(insert(profiles).values(node_uuid=node, generation=1, revision=1, ports={}, source_config_id=saved,
                         updated_at=now, encrypted_native_config=source["encrypted_native_config"]))
        await db.commit()
        assert set(await host_inbounds(db)) == {"shared"}
        assert await change_archive(db, "blazecore", saved, True) == "ok"
        document = await archived_document(db, "blazecore", saved)
        assert "shared" in document["inbounds"]
        assert "127.0.0.1" not in str(document)
        assert not await shared_inbound_names(db)
        assert not await host_sources(db)
        assert await assignment_source(db, saved) is None
        assert not await rename_saved(db, saved, 1, "other")
        await db.execute(insert(desired).values(node_uuid=node, generation=2, action="deploy", image_version="test",
                         updated_at=now, source_core_id=int(numeric)))
        await db.execute(insert(managed).values(node_uuid=node, inbound_tag="shared", created_at=now))
        await db.commit()
        assert await host_sources(db) == {("xray", numeric, 2, None, node)}
        assert await shared_inbound_names(db) == {"shared"}
        assert await change_archive(db, "xray", numeric, True) == "ok"
        assert not await shared_inbound_names(db)
        assert not await host_sources(db)
        await db.execute(desired.update().values(source_core_id=None))
        await db.execute(insert(sources).values(node_uuid=node, config_id=saved, revision=1))
        await db.commit()
        assert not await shared_inbound_names(db)
        assert await change_archive(db, "blazecore", saved, False) == "ok"
        assert await archived_document(db, "blazecore", saved) is None
        await db.execute(blaze.update().values(action="stop"))
        await db.commit()
        assert await host_sources(db) == {("document", saved, 1, "shared", node)}
        await db.execute(desired.update().values(action="stop"))
        await db.commit()
        assert not await host_sources(db)


@pytest.mark.asyncio
async def test_deployed_inbound_protects_the_current_xray_source(tmp_path):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'deployed.db'}")
    try:
        sessions, numeric, saved = await _seed(engine)
        node, now = str(uuid4()), datetime.now(UTC)
        async with sessions() as db:
            await _membership(db, "deployed-only")
            await db.execute(insert(registrations).values(node_uuid=node, display_name="Test", secret_hash="synthetic",
                             status="approved", agent_version="test", capabilities=[], created_at=now))
            await db.execute(insert(desired).values(node_uuid=node, generation=1, action="deploy", image_version="test",
                             updated_at=now, source_core_id=int(numeric)))
            await db.execute(insert(managed).values(node_uuid=node, inbound_tag="deployed-only", created_at=now))
            await db.commit()
            assert not await archive_allowed(db, "xray", numeric)
            assert await change_archive(db, "xray", numeric, True) == "linked"
            await db.execute(desired.update().where(desired.c.node_uuid == node).values(source_core_id=None))
            await db.execute(insert(sources).values(node_uuid=node, config_id=saved, revision=1))
            await db.commit()
            assert await archive_allowed(db, "xray", numeric)
            assert await change_archive(db, "blazecore", saved, True) == "linked"
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_host_totals_across_saved_inbounds(tmp_path):
    from app.core_configs_catalog.adapters.archive import set_host_visibility
    from app.core_configs_catalog.adapters.repository import saved_row, write_native_document

    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'counts.db'}")
    try:
        sessions, _, saved = await _seed(engine)
        async with sessions() as db:
            row = await saved_row(db, saved)
            entries = [managed_xhttp_entry(tag, "127.0.0.1", port, "/fixture")
                       for tag, port in (("shared", 32046), ("second", 32047))]
            await write_native_document(db, row, entries, document_v1=True)
            for tag, amount in (("shared", 2), ("second", 1), ("unrelated", 1)):
                inbound = ProxyInbound(tag=tag)
                for i in range(amount):
                    inbound.hosts.append(ProxyHost(remark=tag, port=443, path=None, priority=i,
                                                   allowinsecure=None, alpn=[], status=[]))
                db.add(inbound)
            await db.commit()
            assert not await configuration_host_counts(db)
            await set_host_visibility(db, "blazecore", saved, True)
            assert await configuration_host_counts(db) == {saved: 3}
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_http_permissions_and_membership_added_after_menu_open(tmp_path):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'http.db'}")
    sessions, numeric, _ = await _seed(engine)
    app = FastAPI()
    app.include_router(router)

    async def session():
        async with sessions() as db:
            yield db

    app.dependency_overrides[get_db] = session
    app.dependency_overrides[get_current] = lambda: AdminDetails(username="reader", role=AdminRoleData(
        permissions={"cores": {"read": True}}))
    path = "/api/cores/archive/xray/" + numeric
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://fixture") as http:
            assert (await http.get("/api/cores/host-counts")).status_code == 403
            assert (await http.put(path, json={"archived": True})).status_code == 403
            app.dependency_overrides[get_current] = lambda: AdminDetails(username="owner", role=AdminRoleData(is_owner=True))
            unavailable = await http.get("/api/cores/archive/xray/unknown")
            assert unavailable.status_code == 409 and unavailable.json()["detail"] == "unavailable"
            assert (await http.put(path, json={"archived": True})).json() == {"archived": True}
            page = (await http.get("/api/cores/archive")).json()
            assert [item["id"] for item in page["items"]] == [numeric]
            app.dependency_overrides[get_current] = lambda: AdminDetails(username="reader", role=AdminRoleData(
                permissions={"cores": {"read": True}}))
            assert (await http.get(path + "/document")).json()["document"]["inbounds"] == [{"tag": "shared"}]
            assert (await http.put(path, json={"archived": False})).status_code == 403
            app.dependency_overrides[get_current] = lambda: AdminDetails(username="owner", role=AdminRoleData(is_owner=True))
            assert (await http.put(path, json={"archived": False})).json() == {"archived": False}
            assert (await http.get(path)).json() == {"allowed": True}
            async with sessions() as db:
                await _membership(db, "shared")
            response = await http.put(path, json={"archived": True})
            assert response.status_code == 409 and response.json()["detail"] == "linked"
            assert (await http.get("/api/cores/archive")).json()["items"] == []
    finally:
        await engine.dispose()


def test_archive_migration_preserves_rows():
    migration = importlib.import_module("app.db.migrations.versions.83ed5b0d1cb7_core_catalog_archive")
    engine = create_engine("sqlite://")
    tables = ("core_configs", "blazecore_saved_configs")
    with engine.begin() as conn:
        for table in tables:
            conn.exec_driver_sql(f"CREATE TABLE {table} (name TEXT)")
            conn.exec_driver_sql(f"INSERT INTO {table} VALUES ('existing')")
        with Operations.context(MigrationContext.configure(conn)):
            migration.upgrade()
            for table in tables:
                assert conn.exec_driver_sql(f"SELECT * FROM {table}").one() == ("existing", None)
            migration.downgrade()
            for table in tables:
                assert conn.exec_driver_sql(f"SELECT * FROM {table}").one() == ("existing",)
    engine.dispose()


@pytest.mark.asyncio
async def test_archive_wins_against_stale_single_and_bulk_deletion(tmp_path):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'delete.db'}")
    try:
        sessions, identifier, _ = await _seed(engine)
        key = int(identifier)
        async with sessions() as reader, sessions() as writer:
            stale = await reader.get(CoreConfig, key)
            other = CoreConfig(name="Other", config={"inbounds": []})
            writer.add(other)
            await remember(writer, key, 1, {"name": "West"})
            await writer.commit()
            assert await change_archive(writer, "xray", identifier, True) == "ok"
            assert stale.archived_at is None
            assert (await lock_deletion_selection(reader, [key]))[0].archived_at is not None
            for ids in ([key], [other.id, key]):
                with pytest.raises(CoreRevisionConflict):
                    await remove_cores(reader, ids)
                assert set(await reader.scalars(select(CoreConfig.id))) == {key, other.id}
                assert await reader.scalar(select(history.c.xray_id)) == key
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_assigned_hosts_keep_listener_snapshots_and_exclusions(tmp_path):
    from app.core_configs_catalog.adapters.repository import saved_row, write_native_document

    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'snapshots.db'}")
    try:
        sessions, numeric, saved = await _seed(engine)
        node, other, now = str(uuid4()), str(uuid4()), datetime.now(UTC)
        async with sessions() as db:
            for uid in (node, other):
                await db.execute(insert(registrations).values(node_uuid=uid, display_name=uid, secret_hash="synthetic",
                                 status="approved", agent_version="test", capabilities=[], created_at=now))
            source = await assignment_source(db, saved)
            await db.execute(insert(blaze).values(node_uuid=node, action="deploy", generation=1, updated_at=now))
            await db.execute(insert(profiles).values(
                node_uuid=node, generation=1, revision=5, ports={}, source_config_id=saved, source_config_revision=1,
                updated_at=now, encrypted_native_config=source["encrypted_native_config"], native_summary={"names": ["shared"]},
            ))
            core = await db.get(CoreConfig, int(numeric))
            core.exclude_inbound_tags = {"private"}
            config = {
                "inbounds": [{"tag": tag, "protocol": "vless", "port": port, "settings": {"decryption": "none"}}
                             for tag, port in (("visible", 28001), ("private", 28002))],
                "outbounds": [{"tag": "direct", "protocol": "freedom"}],
            }
            await db.execute(insert(desired).values(node_uuid=other, generation=2, action="deploy", image_version="test",
                             updated_at=now, source_core_id=int(numeric), config=config))
            for tag in ("shared", "visible", "private"):
                inbound = ProxyInbound(tag=tag)
                inbound.hosts.append(ProxyHost(remark=tag, port=443, path=None, priority=1, allowinsecure=None, alpn=[], status=[]))
                db.add(inbound)
            await db.commit()
            assert await set_host_visibility(db, "blazecore", saved, True)
            draft = managed_xhttp_entry("replacement", "127.0.0.1", 32046, "/draft")
            await write_native_document(db, await saved_row(db, saved), [draft], document_v1=True)
            inbounds = await host_inbounds(db)
            assert set(inbounds) == {"visible", "shared"}
            assert inbounds["shared"]["path"] == "/fixture"
            assert inbounds["visible"]["port"] == 28001
            assert await configuration_host_counts(db) == {saved: 1, numeric: 1}
            await db.execute(blaze.update().values(action="stop"))
            await db.commit()
            assert set(await host_inbounds(db)) == {"visible", "replacement"}
    finally:
        await engine.dispose()
