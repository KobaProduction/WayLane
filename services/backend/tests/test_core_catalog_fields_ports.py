"""The field editor can be exercised without SQLAlchemy, cryptography, or HTTP."""

import asyncio
from copy import deepcopy

import pytest

from app.core_catalog_fields.application import edit_field
from app.core_catalog_fields.domain import FieldConflict, FieldRevision
from app.core_catalog_fields.domain.codec import (
    import_document,
    is_document_record,
    parse_source,
    project_record,
    serialize_source,
)


class Store:
    def __init__(self, *, revision: int = 3, present: bool = True, race: bool = False):
        self.events = []
        self.original = [{"global_settings": {"reload_grace_secs": 30}}]
        self.loaded = FieldRevision("test-core", revision, "opaque")
        self.present = present
        self.race = race

    async def load(self, config_id):
        self.events.append(("load", config_id))
        return self.loaded if self.present else None

    def decode(self, document):
        assert document is self.loaded
        self.events.append(("decode", document.revision))
        return deepcopy(self.original)

    async def save(self, document, entries):
        assert document is self.loaded
        self.events.append(("save", document.revision))
        if self.race:
            raise FieldConflict("lower CAS lost")
        return {"id": document.id, "revision": document.revision + 1}


def edit(store, change, *, keep_unchanged=False):
    return asyncio.run(edit_field(
        store, "test-core", 3, change, stale_message="stale test", keep_unchanged=keep_unchanged,
    ))


@pytest.mark.parametrize("present,revision", [(False, 3), (True, 4)])
def test_stale_catalogue_never_decodes_or_mutates(present, revision):
    store = Store(present=present, revision=revision)
    with pytest.raises(FieldConflict, match="stale test"):
        edit(store, lambda entries: pytest.fail("A bad revision must stop before mutation"))
    assert store.events == [("load", "test-core")]


def test_noop_preserves_the_existing_revision_and_no_cas():
    store = Store()
    assert edit(store, lambda entries: entries, keep_unchanged=True) == {
        "id": "test-core", "revision": 3, "unchanged": True,
    }
    assert store.events == [("load", "test-core"), ("decode", 3)]


def test_freeform_domain_mutation_leaves_persistence_as_the_cas_authority():
    store = Store()

    def add(entries):
        return [*entries, {"name": "new-synthetic-listener"}]

    assert edit(store, add) == {"id": "test-core", "revision": 4}
    assert store.original == [{"global_settings": {"reload_grace_secs": 30}}]
    assert store.events == [("load", "test-core"), ("decode", 3), ("save", 3)]
    losing = Store(race=True)
    with pytest.raises(FieldConflict, match="lower CAS lost"):
        edit(losing, add)
    assert losing.events == store.events


@pytest.mark.parametrize("routing", [{}, {"rules": []}])
def test_implicit_and_empty_routes_keep_editor_shape_and_block_by_default(routing):
    entries = [{"name": "listener", "address": "127.0.0.1:12345", **routing}]
    record = parse_source(serialize_source(entries))
    assert record["document"]["routing"]["listener"] == {"rules": [], "default": {"type": "reject"}}
    assert project_record(record) == entries


def test_codec_roundtrips_v1_and_never_admits_legacy_json_as_a_document():
    entries = [
        {"global_settings": {"reload_grace_secs": 9, "unmapped_setting": {"fake": [1]}}},
        {"name": "in", "address": "127.0.0.1:12468",
         "rules": [{"conditions": {"any_destination": True}, "action": "allow", "client_chain": "direct"}]},
        {"pem": "fixture-pem", "data": "SYNTHETIC"},
    ]
    encoded = serialize_source(entries)
    assert is_document_record(encoded)
    assert project_record(parse_source(encoded)) == entries
    assert not is_document_record("[]")
    with pytest.raises(ValueError, match="Expected a migrated BlazeCore document"):
        parse_source("[]")
    with pytest.raises(ValueError, match="Replace all template placeholders"):
        import_document({"version": 1, "settings": {"unknown": "REPLACE_WITH_SECRET"}})
