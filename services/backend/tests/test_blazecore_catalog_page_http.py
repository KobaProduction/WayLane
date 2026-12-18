"""Format-aware pagination uses real routes with disposable SQL and synthetic data."""

from contextlib import asynccontextmanager
from datetime import UTC, datetime
from uuid import UUID

import pytest
import pytest_asyncio
from cryptography.fernet import Fernet
from fastapi import FastAPI, HTTPException
from httpx import ASGITransport, AsyncClient
from sqlalchemy import event, insert, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core_catalog_records import adapters
from app.core_configs_catalog.adapters.document import encode_source
from app.db.base import get_db
from app.db.models import blazecore_saved_configs
from app.models.admin import AdminDetails, AdminRoleData
from app.routers.authentication import get_current
from app.routers.saved_core_configs import router
from app.tls_material.adapters.vault import encrypt_private_key

BASE = "/api/core-configurations/blazecore"
PAGE = BASE + "/catalog-page"
FIXTURE_COUNT = 125


def _actor(permissions):
    return AdminDetails(username="fixture-editor", role=AdminRoleData(permissions=permissions))


def _identifier(index):
    return str(UUID(int=index + 1))


def _fixture_documents():
    now = datetime.now(UTC)
    modern = encode_source([])
    pilot = encrypt_private_key("[]")
    labels = {7: ["alpha", "beta"], 106: ["Вход-Второй"], 107: ["вход-последний"]}
    for index in range(FIXTURE_COUNT):
        yield {
            "id": _identifier(index),
            "name": f"Document {index:03d}",
            "revision": 1,
            "encrypted_native_config": pilot if index in (1, 106) else modern,
            "native_summary": {"names": labels.get(index, [])},
            "created_at": now,
            "updated_at": now,
        }


@asynccontextmanager
async def _catalog_http(engine, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    sessions = async_sessionmaker(engine)
    app = FastAPI()
    app.include_router(router)

    async def session():
        async with sessions() as db:
            yield db

    app.dependency_overrides[get_db] = session
    app.dependency_overrides[get_current] = lambda: _actor({"cores": {"read": True}})
    async with engine.begin() as conn:
        await conn.run_sync(blazecore_saved_configs.create)
        await conn.execute(insert(blazecore_saved_configs), list(_fixture_documents()))
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://fixture") as http:
        yield app, http, engine


@pytest_asyncio.fixture
async def catalog_http(monkeypatch, tmp_path):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'fixture.db'}")
    try:
        async with _catalog_http(engine, monkeypatch) as fixture:
            yield fixture
    finally:
        await engine.dispose()


def _queries(engine):
    statements = []

    @event.listens_for(engine.sync_engine, "before_cursor_execute")
    def record(_connection, _cursor, statement, params, _context, _many):
        if statement.lstrip().startswith("SELECT") and "FROM blazecore_saved_configs" in statement:
            statements.append((statement, params))

    return statements


def _classifications(monkeypatch):
    attempted = []
    classify = adapters.is_document_source

    def trace(ciphertext):
        attempted.append(ciphertext)
        return classify(ciphertext)

    monkeypatch.setattr(adapters, "is_document_source", trace)
    return attempted


def _assert_bounded_page_queries(statements, ids):
    assert len(statements) == 2
    metadata, encrypted = statements
    assert "encrypted_native_config" not in metadata[0]
    assert "encrypted_native_config" in encrypted[0]
    assert set(encrypted[1]) == set(ids)


@pytest.mark.asyncio
async def test_page_reads_two_queries_and_only_classifies_requested_rows(catalog_http, monkeypatch):
    _, http, engine = catalog_http
    statements, classified = _queries(engine), _classifications(monkeypatch)
    first = await http.get(PAGE, params={"limit": 2})
    assert first.status_code == 200 and first.json()["next_offset"] == 2
    items = first.json()["items"]
    assert [(item["id"], item["editor_format"]) for item in items] == [
        (_identifier(0), "json-v1"), (_identifier(1), "unsupported"),
    ]
    assert len(classified) == 2 and "encrypted_native_config" not in first.text
    _assert_bounded_page_queries(statements, [_identifier(0), _identifier(1)])
    assert "LIMIT" in statements[0][0]
    statements.clear()
    classified.clear()
    last = await http.get(PAGE, params={"limit": 2, "offset": 124})
    assert last.json()["next_offset"] is None
    assert [item["id"] for item in last.json()["items"]] == [_identifier(124)]
    assert len(classified) == 1
    _assert_bounded_page_queries(statements, [_identifier(124)])


async def _assert_search(catalog_http, monkeypatch):
    _, http, engine = catalog_http
    statements, classified = _queries(engine), _classifications(monkeypatch)
    pages = []
    for offset in range(2):
        statements.clear()
        result = await http.get(PAGE, params={"limit": 1, "search": "  ВХОД-  ", "offset": offset})
        assert result.status_code == 200
        pages.append(result.json())
        _assert_bounded_page_queries(statements, [_identifier(106 + offset)])
    assert [page["next_offset"] for page in pages] == [1, None]
    assert [page["items"][0]["editor_format"] for page in pages] == ["unsupported", "json-v1"]
    assert len(classified) == 2
    statements.clear()
    absent = await http.get(PAGE, params={"search": "a-no-match"})
    assert absent.json() == {"items": [], "next_offset": None}
    assert len(statements) == 1 and "encrypted_native_config" not in statements[0][0]
    both_names = (await http.get(PAGE, params={"search": "DOCUMENT 007 alpha beta"})).json()
    assert [item["id"] for item in both_names["items"]] == [_identifier(7)]


@pytest.mark.asyncio
async def test_search_reads_cross_page_unicode_listener_labels_without_other_payloads(catalog_http, monkeypatch):
    await _assert_search(catalog_http, monkeypatch)


@pytest.mark.asyncio
@pytest.mark.postgres
async def test_postgres_search_closes_stream_cursor_before_reading_page_sources(postgres_engine, monkeypatch):
    async with _catalog_http(postgres_engine, monkeypatch) as fixture:
        await _assert_search(fixture, monkeypatch)


@pytest.mark.asyncio
async def test_legacy_client_shape_permissions_and_validation_are_unchanged(catalog_http, monkeypatch):
    app, http, _ = catalog_http
    classified = _classifications(monkeypatch)
    old = (await http.get(BASE)).json()
    assert set(old) == {"items", "count"} and old["count"] == FIXTURE_COUNT
    assert old["items"][106]["native_summary"] == {"names": ["Вход-Второй"]}
    assert "editor_format" not in old["items"][0] and not classified
    formatted = (await http.get(BASE, params={"include_editor_format": True})).json()
    assert formatted["count"] == FIXTURE_COUNT == len(classified)
    assert formatted["items"][106]["editor_format"] == "unsupported"
    assert (await http.get(PAGE, params={"limit": 101})).status_code == 422
    assert (await http.get(PAGE, params={"offset": -1})).status_code == 422

    app.dependency_overrides[get_current] = lambda: _actor({"cores": {"update": True}})
    assert (await http.get(PAGE)).status_code == 403
    assert (await http.get(BASE)).status_code == 403

    def anonymous():
        raise HTTPException(status_code=401, detail="Fixture anonymous")

    app.dependency_overrides[get_current] = anonymous
    assert (await http.get(PAGE)).status_code == 401


@pytest.mark.asyncio
async def test_revision_change_is_retried_and_vault_error_is_not_an_unsupported_record(catalog_http, monkeypatch):
    _, http, engine = catalog_http
    classified = _classifications(monkeypatch)
    changed = False

    @event.listens_for(engine.sync_engine, "before_cursor_execute")
    def change_revision(connection, _cursor, statement, _params, _context, _many):
        nonlocal changed
        if changed or not statement.lstrip().startswith("SELECT") or "encrypted_native_config" not in statement:
            return
        changed = True
        connection.execute(update(blazecore_saved_configs).where(
            blazecore_saved_configs.c.id == _identifier(0),
        ).values(revision=2))

    stale = await http.get(PAGE, params={"limit": 1})
    assert stale.status_code == 409 and not classified
    monkeypatch.delenv("WAYLANE_TLS_SECRET_KEY")
    unavailable = await http.get(PAGE, params={"limit": 1})
    assert unavailable.status_code == 503
    assert unavailable.json() == {"detail": "Unable to verify saved configuration formats"}
    assert (await http.get(BASE)).status_code == 200
