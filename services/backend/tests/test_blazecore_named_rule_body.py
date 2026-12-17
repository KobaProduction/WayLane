"""Scoped, revision-fenced named rule body changes, never a raw document rewrite."""

import asyncio
from copy import deepcopy
from uuid import UUID

import pytest
from cryptography.fernet import Fernet
from fastapi import FastAPI, HTTPException
from httpx import ASGITransport, AsyncClient
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core_catalog_fields.domain.codec import source_record
from app.core_configs_catalog.adapters import repository
from app.core_configs_catalog.adapters.document import encode_source
from app.core_configs_catalog.domain.policies import edit_policy, inventory
from app.core_configs_catalog.domain.routing_rules import change_native_routing_rule, public_native_rule_summaries
from app.db.base import Base, get_db
from app.models.admin import AdminDetails, AdminRoleData
from app.routers.authentication import get_current
from app.routers.saved_core_configs import (
    EditorDocumentInput,
    preview_blazecore_editor_document,
    router,
    save_blazecore_editor_document,
)
from tests.core_editor_fixtures import read_modern_entries

INLINE = {"match": {"domain": ["sealed.example"]}, "action": {"type": "reject"}, "no_resolve": True}


def source():
    bodies = {"outer": {"type": "rules", "rules": [deepcopy(INLINE), "beta"]},
              "beta": {"type": "rules", "rules": []},
              "gamma": {"type": "rules", "rules": []},
              "upstream": {"type": "rules", "rules": ["outer"]}}
    return [{"document_sections": {"rule_sets": bodies}}]


def change(operation="insert", index=1, reference="gamma"):
    return {"scope": "rule_sets", "name": "outer", "operation": f"native_rule_{operation}_reference",
            "index": index, "reference": reference}


def rules(entries):
    return entries[0]["document_sections"]["rule_sets"]["outer"]["rules"]


def test_ordered_reference_insert_replace_atomic_and_sealed():
    original = source()
    inserted = change_native_routing_rule(original, **change())
    assert rules(inserted) == [INLINE, "gamma", "beta"]
    replaced = change_native_routing_rule(inserted, **change("replace", 2, "gamma"))
    assert rules(replaced) == [INLINE, "gamma", "gamma"]
    assert rules(original) == [INLINE, "beta"]
    assert "sealed.example" not in repr(public_native_rule_summaries(replaced))


@pytest.mark.parametrize("patch", [change(reference="absent"), change(reference="outer"),
                                  change(reference="upstream"), change("replace", 0), change(index=7)])
def test_invalid_or_cyclic_reference_rejects_without_mutation(patch):
    data = source()
    with pytest.raises(ValueError):
        change_native_routing_rule(data, **patch)
    assert data == source()


def test_reference_must_target_set_not_named_routing_policy():
    data = source()
    data[0]["document_sections"]["routing"] = {"policy": {"rules": [], "default": {"type": "reject"}}}
    with pytest.raises(ValueError):
        change_native_routing_rule(data, **change(reference="policy"))
    with pytest.raises(ValidationError):
        EditorDocumentInput(expected_revision=1, rule_changes=[{**change(), "scope": "inbounds"}])


@pytest.mark.parametrize("protected", [{"match": {"unsupported": ["private"]}, "action": {"type": "reject"}},
                                        {**INLINE, "anti_dpi": "private-profile"}])
def test_opaque_body_is_not_editable_or_removable_by_index(protected):
    data = source()
    rules(data).append(protected)
    owner = next(row for row in public_native_rule_summaries(data) if row["name"] == "outer")
    assert owner == {"scope": "rule_sets", "name": "outer", "editable": False, "rule_count": 3, "rules": []}
    for patch in (change(), {"scope": "rule_sets", "name": "outer", "operation": "native_rule_remove", "index": 2}):
        with pytest.raises(ValueError, match="Protected"):
            change_native_routing_rule(data, **patch)
    del data[0]["document_sections"]["rule_sets"]["upstream"]  # No references prevent whole-set deletion.
    assert next(item for item in inventory(data) if item["name"] == "outer")["body_editable"] is False
    with pytest.raises(ValueError, match="Protected"):
        edit_policy(data, {"operation": "policy_remove", "section": "rule_sets", "name": "outer"},
                    source_record_from_entries=source_record)
    assert rules(data)[2] == protected


@pytest.mark.parametrize("reference", ["protected", "wrapper"])
def test_direct_and_transitive_reference_to_opaque_target_are_rejected(reference):
    data = source()
    sets = data[0]["document_sections"]["rule_sets"]
    guarded = {**INLINE, "action": {"type": "route", "target": "direct"}, "anti_dpi": "private"}
    sets.update({"protected": {"type": "rules", "rules": [guarded]},
                 "wrapper": {"type": "rules", "rules": ["protected"]}})
    before = deepcopy(data)
    with pytest.raises(ValueError, match="editable inline"):
        change_native_routing_rule(data, **change(reference=reference))
    assert data == before


def test_source_set_is_not_a_rule_body_and_does_not_expose_its_location():
    data = source()
    data[0]["document_sections"]["rule_sets"]["outer"] = {"type": "sources", "rules": ["private-location"]}
    owner = next(row for row in public_native_rule_summaries(data) if row["name"] == "outer")
    assert owner["editable"] is False
    assert "private-location" not in repr(owner)
    with pytest.raises(ValueError, match="Protected"):
        change_native_routing_rule(data, **change())


def test_saved_named_body_preview_roundtrip_and_revision_fence(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def exercise():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'named-body.db'}")
        try:
            async with engine.begin() as conn:
                await conn.run_sync(Base.metadata.create_all)
            async with async_sessionmaker(engine, expire_on_commit=False)() as db:
                entries = source()
                sets = entries[0]["document_sections"]["rule_sets"]
                sets["protected"] = {"type": "rules", "rules": [{"match": {"any_destination": True}, "action": {"type": "reject"}}]}
                sets["wrapper"] = {"type": "rules", "rules": ["protected"]}
                row = await repository.create_empty_saved(db, "Named rule fixture", encode_source(entries))
                identifier = UUID(row["id"])
                app = FastAPI()
                app.include_router(router)
                app.dependency_overrides[get_db] = lambda: db
                app.dependency_overrides[get_current] = lambda: AdminDetails(username="fixture", role=AdminRoleData(is_owner=True))
                url = "/api/core-configurations/blazecore/" + str(identifier) + "/editor-document"
                async with AsyncClient(transport=ASGITransport(app=app), base_url="http://fixture.test") as http:
                    for ref in ("protected", "wrapper"):
                        patch = {"expected_revision": row["revision"], "rule_changes": [change(reference=ref)]}
                        assert (await http.post(url + "/preview", json=patch)).status_code == 422
                        assert (await http.put(url, json=patch)).status_code == 422
                    assert (await repository.saved_row(db, str(identifier)))["revision"] == row["revision"]
                body = EditorDocumentInput(expected_revision=row["revision"], rule_changes=[change()])
                preview = await preview_blazecore_editor_document(identifier, body, db, None)
                assert [r["rule_count"] for r in preview["routing_rules"]["listeners"] if r["name"] == "outer"] == [3]
                assert "sealed.example" not in str(preview)
                assert (await repository.saved_row(db, str(identifier)))["revision"] == row["revision"]
                saved = await save_blazecore_editor_document(identifier, body, db, None)
                assert saved["revision"] == row["revision"] + 1
                native = read_modern_entries((await repository.saved_row(db, str(identifier)))["encrypted_native_config"])
                assert rules(native) == [INLINE, "gamma", "beta"]
                with pytest.raises(HTTPException) as stale:
                    await save_blazecore_editor_document(identifier, body, db, None)
                assert stale.value.status_code == 409
        finally:
            await engine.dispose()

    asyncio.run(exercise())
