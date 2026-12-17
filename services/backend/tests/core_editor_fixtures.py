"""Explicit canonical modern fixture inputs; never re-tag an existing saved row."""

from app.core_configs_catalog import application, repository
from app.core_configs_catalog.document import encode_source, project_record, read_source


async def modern_draft(db, name):
    return await repository.create_empty_saved(db, name, encode_source([]))


async def append_modern_entries(db, config_id, revision, entries):
    return await application.update_saved_editor_document(db, config_id, revision, entry_changes=[
        {"operation": "native_entries_append", "entries": entries},
    ])


def read_modern_entries(ciphertext):
    return project_record(read_source(ciphertext))
