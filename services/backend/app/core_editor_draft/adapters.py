"""Adapt the existing catalog codecs, protected renderer, preset compiler and SQL session."""

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.blazecore_xhttp.adapters import decode_xhttp_publications
from app.core_catalog_bindings import adapters as preset_bindings
from app.core_catalog_fields.domain.codec import source_record
from app.core_configs_catalog.adapters import repository
from app.core_configs_catalog.adapters.document import encode_source, modern_entries
from app.core_configs_catalog.adapters.json_source import apply_source, referenced_source
from app.core_configs_catalog.adapters.native_json_view import apply_document_v1, protected_document_v1
from app.core_configs_catalog.adapters.rename import renamed_row
from app.core_configs_catalog.domain import (
    SavedConfigurationError,
    SavedRevisionConflict,
    anti_dpi,
    configuration_name,
    dependency_index,
    public_native_routes,
)
from app.core_configs_catalog.domain.dns import public_dns_scopes, public_listener_dns
from app.core_configs_catalog.domain.draft_changes import NativeDraftCodecs, apply_draft_changes
from app.core_configs_catalog.domain.editor_controls import edit_reload_grace, editor_controls
from app.core_configs_catalog.domain.inbounds import inbound_inventory
from app.core_configs_catalog.domain.routing_rules import public_native_rule_summaries
from app.core_editor_draft import application
from app.core_editor_draft.domain import (
    Draft,
    DraftConflict,
    DraftCreated,
    DraftIntegrityConflict,
    DraftRevision,
    DraftSaved,
    DraftWriteReceipt,
)
from app.core_editor_history.adapters import SQLVersionHistory
from app.core_editor_history.application import select_blaze_draft_source
from app.core_editor_history.domain import RevisionUnavailable
from app.db.base import begin_immediate_if_sqlite
from app.tls_material.adapters.pems import validate_certificate_pair

_DRAFT_CODECS = NativeDraftCodecs(
    validate_certificate_pair, source_record, apply_document_v1, edit_reload_grace, protected_document_v1,
)


def transform_native_draft(original: list[dict], draft: Draft) -> list[dict]:
    return apply_draft_changes(original, draft, _DRAFT_CODECS)


def _draft_revision(row: dict) -> DraftRevision[dict]:
    return DraftRevision(row["id"], row["name"], row["revision"], row["native_summary"], row,
                         has_renamed_bindings="renamed_bindings" in row)


class CatalogDraftReader:
    transform = staticmethod(transform_native_draft)
    apply_source = staticmethod(apply_source)

    def __init__(self, db: AsyncSession, *, render: bool = False):
        self.db = db
        self.render = render

    async def load(self, config_id: str) -> DraftRevision[dict] | None:
        row = await repository.saved_row(self.db, config_id)
        return _draft_revision(row) if row is not None else None

    async def renamed(self, document: DraftRevision[dict], changes: list) -> DraftRevision[dict]:
        bindings = await repository.list_preset_bindings(self.db, document.id)
        return _draft_revision(renamed_row(document.snapshot, bindings, changes))

    def entries(self, document: DraftRevision[dict]) -> list:
        return modern_entries(document.snapshot["encrypted_native_config"])

    async def source(self, original: list[dict], draft: Draft) -> list[dict]:
        try:
            return await select_blaze_draft_source(SQLVersionHistory(self.db), draft.config_id, original, draft.entry_changes)
        except RevisionUnavailable as exc:
            raise SavedConfigurationError(str(exc)) from exc

    async def references(self, document: DraftRevision[dict], entries: list, changes: list) -> list[dict]:
        try:
            return await preset_bindings.draft_references(self.db, document.snapshot, entries, changes)
        except preset_bindings.BindingConflict as exc:
            raise SavedConfigurationError(str(exc)) from exc

    async def bindings(self, document: DraftRevision[dict], updated, changes):
        try:
            return await preset_bindings.preview_document_binding_changes(
                self.db, document.snapshot, updated, changes, render=self.render,
            )
        except preset_bindings.BindingConflict as exc:
            raise SavedConfigurationError(str(exc)) from exc

    async def validate_preview(self, document: DraftRevision[dict], updated: list, bindings: dict) -> dict:
        return await repository.validate_native_document(
            self.db, document.snapshot, updated, retained_bindings=bindings["retained"], document_v1=True,
        )

    async def presentation(self, document: DraftRevision[dict], original, updated, bindings, draft):
        summary = await self.validate_preview(document, updated, bindings)
        if self.render:
            protected = protected_document_v1(bindings["compiled_entries"], draft.config_id, draft.revision)
            return {"revision": draft.revision, "document": protected}
        return self._form(document.snapshot, draft, original, updated, bindings, summary)

    @staticmethod
    def _form(row: dict, draft: Draft, original: list, updated: list, bindings: dict, summary: dict) -> dict:
        revision = draft.revision
        publications = decode_xhttp_publications(row["encrypted_xhttp_publications"])
        dependencies = dependency_index(updated, bindings["workspace"]["bindings"], publications)
        return {
            "id": row["id"], "name": row["name"], "revision": revision, "native_summary": summary,
            "preset_bindings": bindings["workspace"], "preset_preview": bindings["preview"],
            "controls": editor_controls(updated),
            "base_document": protected_document_v1(original, draft.config_id, revision),
            "document": protected_document_v1(updated, draft.config_id, revision),
            "inbounds": {**inbound_inventory(updated, revision), "dependencies": dependencies},
            "dns": {"revision": revision, "listeners": public_listener_dns(updated), "scopes": public_dns_scopes(updated)},
            "routing_rules": {"revision": revision, "listeners": public_native_rule_summaries(updated)},
            "routing_graph": {"id": row["id"], "revision": revision, **public_native_routes(updated),
                              "dependencies": dependencies},
            "anti_dpi": {"revision": revision, **anti_dpi.public_overview(updated)},
        }


def _reload_grace_setting(entries: list) -> application.ReloadGraceSetting:
    value = editor_controls(entries)["reload_grace"]
    return application.ReloadGraceSetting(value["mode"], value.get("seconds"))


async def preview_reload_grace(
    db: AsyncSession, config_id: str, expected_revision: int, seconds: int | None,
) -> tuple[application.ReloadGraceSetting, application.ReloadGraceSetting]:
    """Validate the full edit without producing the panel-only editor presentation."""
    reader = CatalogDraftReader(db)
    draft = application.reload_grace_draft(config_id, expected_revision, seconds)
    prepared = await application.prepare_preview(reader, draft)
    await reader.validate_preview(prepared.document, prepared.updated, prepared.bindings)
    return _reload_grace_setting(prepared.original), _reload_grace_setting(prepared.updated)


class CatalogDraftWriter:
    def __init__(self, db: AsyncSession, *, commit: bool = True):
        self.db, self.commit = db, commit

    async def lock(self):
        await begin_immediate_if_sqlite(self.db)

    def name(self, value):
        return configuration_name(value)

    async def create(self, name: str) -> DraftCreated:
        result = await repository.create_empty_saved(self.db, name, encode_source([]), commit=False)
        return {"id": result["id"], "name": result["name"], "revision": result["revision"],
                "native_summary": result["native_summary"], "created_at": result["created_at"],
                "updated_at": result["updated_at"]}

    async def finish_empty(self):
        await self.db.commit()

    async def rename(self, document: DraftRevision[dict], revision: int, name: str) -> bool:
        return await repository.rename_saved(self.db, document.id, revision, name)

    async def save(
        self, document: DraftRevision[dict], entries: list[dict], name: str | None,
        skip_archive: bool, bindings: dict | None,
    ) -> DraftSaved:
        options = {} if bindings is None else {"binding_changes": bindings["normalized"],
                                               "retained_bindings": bindings["retained"]}
        result = await repository.write_native_document(
            self.db, document.snapshot, entries, name=name, skip_archive=skip_archive, document_v1=True,
            expected_revision=document.revision, commit=self.commit, **options,
        )
        return {"id": result["id"], "name": result["name"], "revision": result["revision"],
                "native_summary": result["native_summary"]}


async def update_saved_protected_json(
    db: AsyncSession, config_id: str, revision: int, edited: dict,
) -> DraftWriteReceipt:
    return await update_saved_editor_document(db, config_id, revision, protected_document=edited)


async def preview_saved_editor_document(
    db: AsyncSession, config_id: str, revision: int, *,
    inbound_changes: list[dict] | None = None,
    egress_changes: list[dict] | None = None,
    anti_dpi_changes: list[dict] | None = None,
    preset_binding_changes: list[dict] | None = None,
    routing_links: list[dict] | None = None,
    group_policies: list[dict] | None = None,
    dns_changes: list[dict] | None = None,
    rule_changes: list[dict] | None = None,
    entry_changes: list[dict] | None = None,
    protected_document: dict | None = None,
) -> dict:
    return await preview_draft(db, Draft(
        config_id, revision, inbound_changes=inbound_changes, egress_changes=egress_changes,
        anti_dpi_changes=anti_dpi_changes, preset_binding_changes=preset_binding_changes,
        routing_links=routing_links, group_policies=group_policies, dns_changes=dns_changes,
        rule_changes=rule_changes, entry_changes=entry_changes, protected_document=protected_document,
    ))


async def owner_json(db: AsyncSession, draft: Draft, *, render: bool) -> dict:
    """Return plaintext only through the dedicated, non-cacheable owner route."""
    reader = CatalogDraftReader(db, render=render)
    prepared = await application.prepare_preview(reader, draft)
    bindings = prepared.bindings
    if render:
        await reader.validate_preview(prepared.document, prepared.updated, bindings)
        document = source_record(bindings["compiled_entries"])["document"]
    else:
        document = referenced_source(prepared.updated, bindings["workspace"]["bindings"])
    return {"revision": draft.revision, "document": document}


async def preview_draft(db: AsyncSession, draft: Draft, *, render: bool = False) -> dict:
    """Preview an assembled draft with the existing read-only revision ports."""
    try:
        return await application.preview(CatalogDraftReader(db, render=render), draft)
    except DraftConflict as exc:
        raise SavedRevisionConflict(str(exc)) from exc


async def update_saved_editor_document(
    db: AsyncSession, config_id: str, revision: int, *,
    name: str | None = None,
    inbound_changes: list[dict] | None = None,
    egress_changes: list[dict] | None = None,
    anti_dpi_changes: list[dict] | None = None,
    preset_binding_changes: list[dict] | None = None,
    routing_links: list[dict] | None = None,
    group_policies: list[dict] | None = None,
    dns_changes: list[dict] | None = None,
    rule_changes: list[dict] | None = None,
    entry_changes: list[dict] | None = None,
    protected_document: dict | None = None,
) -> DraftWriteReceipt:
    """Apply one editor Draft under a single CAS and revision increment.

    Only typed native operations and guarded JSON replacements are accepted.
    Protected fields are resolved against the post-adapter revision-bound
    projection; plaintext and unknown native fields stay behind the Backend.
    No Node apply occurs.
    """
    return await save_draft(db, Draft(
        config_id, revision, name=name, inbound_changes=inbound_changes, egress_changes=egress_changes,
        anti_dpi_changes=anti_dpi_changes, preset_binding_changes=preset_binding_changes,
        routing_links=routing_links, group_policies=group_policies, dns_changes=dns_changes,
        rule_changes=rule_changes, entry_changes=entry_changes, protected_document=protected_document,
    ))


async def save_draft(db: AsyncSession, draft: Draft) -> DraftWriteReceipt:
    try:
        return await application.save(CatalogDraftReader(db), CatalogDraftWriter(db), draft)
    except DraftConflict as exc:
        raise SavedRevisionConflict(str(exc)) from exc


async def save_panel_draft(db: AsyncSession, draft: Draft) -> DraftWriteReceipt:
    """Own the panel transaction; a rejected new draft must not reserve its name."""
    try:
        return await save_draft(db, draft)
    except IntegrityError:
        await db.rollback()
        raise DraftIntegrityConflict("Saved document or preset binding conflict") from None
    except Exception:
        if draft.creating:
            await db.rollback()
        raise
