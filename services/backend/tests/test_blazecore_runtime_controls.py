"""Bounds, redaction, ACL and revision-fenced settings entry point."""

import asyncio
import json
from copy import deepcopy

import pytest
from cryptography.fernet import Fernet
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core_configs_catalog.adapters import repository
from app.core_configs_catalog.domain.editor_controls import edit_reload_grace, editor_controls
from app.db.base import Base, get_db
from app.models.admin import AdminDetails, AdminRoleData
from app.routers.authentication import get_current
from app.routers.saved_core_configs import EditorDocumentInput, router
from tests.core_editor_fixtures import modern_draft, read_modern_entries


def change(value):
    return {"operation": "reload_grace", "seconds": value}


def test_draft_only_mutation_preserves_unrelated_data_and_never_projects_pem():
    sample = [{"pem": "public-name", "data": "SYNTHETIC_PROTECTED"},
              {"pem": "bad name / private", "data": "OTHER_SYNTHETIC"},
              {"global_settings": {"future": {"nested": "KEEP_THIS"}}}]
    original = deepcopy(sample)
    modified = edit_reload_grace(sample, change(0))
    assert editor_controls(modified) == {
        "reload_grace": {"mode": "explicit", "seconds": 0},
        "certificate_names": ["public-name"], "other_certificates": 1,
    }
    assert edit_reload_grace(modified, change(None)) == original == sample
    assert edit_reload_grace(sample[:2], change(86400))[:2] == sample[:2]
    assert edit_reload_grace(sample[:2], change(None)) == sample[:2]
    for malformed in [[{"global_settings": {"reload_grace_secs": True}}], [{"global_settings": None}],
                      [{"global_settings": {}}, {"global_settings": {}}]]:
        assert editor_controls(malformed)["reload_grace"] == {"mode": "unsupported"}
        with pytest.raises(ValueError):
            edit_reload_grace(malformed, change(10))


@pytest.mark.parametrize("bad", [True, -1, 86401, 1.5, "12", {}, []])
def test_bad_value_and_extra_fields_are_rejected(bad):
    with pytest.raises(ValidationError):
        EditorDocumentInput(expected_revision=1, entry_changes=[change(bad)])
    with pytest.raises(ValidationError):
        EditorDocumentInput(expected_revision=1, entry_changes=[{**change(0), "private_key": "ignored?"}])
    with pytest.raises(ValueError):
        edit_reload_grace([], change(bad))


def test_api_preview_save_reset_and_stale_refusal(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def exercise():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'controls.db'}")
        try:
            async with engine.begin() as conn:
                await conn.run_sync(Base.metadata.create_all)
            async with async_sessionmaker(engine, expire_on_commit=False)() as db:
                row = await modern_draft(db, "controls-fixture")
                url = "/api/core-configurations/blazecore/" + row["id"]
                app = FastAPI()
                app.include_router(router)
                app.dependency_overrides[get_db] = lambda: db
                owner = AdminDetails(username="fixture", role=AdminRoleData(is_owner=True))
                app.dependency_overrides[get_current] = lambda: owner
                async with AsyncClient(transport=ASGITransport(app=app), base_url="http://control.test") as http:
                    initial = await http.get(url + "/editor-controls")
                    assert initial.status_code == 200 and initial.json()["controls"]["reload_grace"]["mode"] == "default"
                    payload = {"expected_revision": 1, "entry_changes": [change(0)]}
                    preview = await http.post(url + "/editor-document/preview", json=payload)
                    assert preview.status_code == 200, preview.text
                    assert preview.json()["controls"]["reload_grace"] == {"mode": "explicit", "seconds": 0}
                    assert "$waylane_protected" in json.dumps(preview.json()["document"]["settings"]["reload_grace_secs"])
                    assert (await repository.saved_row(db, row["id"]))["revision"] == 1
                    saved = await http.put(url + "/editor-document", json=payload)
                    assert saved.status_code == 200 and saved.json()["revision"] == 2, saved.text
                    assert (await http.put(url + "/editor-document", json=payload)).status_code == 409
                    draft = await repository.saved_row(db, row["id"])
                    assert read_modern_entries(draft["encrypted_native_config"]) == [{"global_settings": {"reload_grace_secs": 0}}]
                    reset = await http.put(url + "/editor-document", json={"expected_revision": 2, "entry_changes": [change(None)]})
                    assert reset.status_code == 200, reset.text
                    assert (await http.get(url + "/editor-controls")).json()["controls"]["reload_grace"] == {"mode": "default", "seconds": 300}
                    app.dependency_overrides[get_current] = lambda: AdminDetails(username="reader", role=AdminRoleData())
                    assert (await http.get(url + "/editor-controls")).status_code == 403
                    denied = {"expected_revision": 3, "entry_changes": [change(86400)]}
                    assert (await http.post(url + "/editor-document/preview", json=denied)).status_code == 403
                    assert (await http.put(url + "/editor-document", json=denied)).status_code == 403
                    assert (await repository.saved_row(db, row["id"]))["revision"] == 3
        finally:
            await engine.dispose()

    asyncio.run(exercise())
