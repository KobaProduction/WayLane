"""Connect checked-apply ports to SQLAlchemy, encrypted profile storage and native compilation."""

import json
from datetime import UTC, datetime
from typing import Protocol

from sqlalchemy import delete, insert, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.blazecore_native_gate.adapters.document import (
    BlazeDocumentEditorInput,
    BlazeNativeEditorInput,
    validate_document_entries,
)
from app.blazecore_profile.adapters import document_profile_payload
from app.blazecore_replacement.adapters.guard import replacement_switching
from app.blazecore_usage.adapters import lock_running_blaze
from app.blazecore_xhttp.adapters import decode_xhttp_publications
from app.core_catalog_fields.domain.codec import project_record
from app.core_configs_catalog.adapters import repository
from app.core_configs_catalog.adapters.document import encode_source, is_document_source, read_source
from app.core_configs_catalog.adapters.preset_bindings import compiled_saved_entries
from app.core_configs_catalog.adapters.scoped_grants import scoped_vless_listener
from app.core_configs_catalog.domain import new_managed_tag
from app.db.crud.settings import read_blazecore_traffic_accounting
from app.db.editor_history import snapshot
from app.db.models import blazecore_apply_plans as plans, core_editor_history as history
from app.tls_material.adapters.vault import decrypt_private_key, encrypt_private_key

from .domain import ApplyConflict, ArchiveDisposition, RevisionKey, active_archive_disposition, owns_rollback_profile


class WriteNativeProfile(Protocol):
    async def __call__(
        self, db: AsyncSession, node_uuid: str, body: BlazeNativeEditorInput, *,
        source_config_id: str | None, source_config_revision: int | None, operation_id: str | None,
    ) -> dict: ...


class NativeAssignment:
    def __init__(self, db, modern_entries, receipt_lookup, previous_profile, write_profile: WriteNativeProfile):
        self.db = db
        self.modern_entries = modern_entries
        self.receipt_lookup, self.archive_lookup = receipt_lookup, previous_profile
        self.write_profile = write_profile

    async def source(self, config_id):
        return await repository.assignment_source(self.db, config_id)

    def verify_modern(self, source):
        self.modern_entries(source["encrypted_native_config"])

    def is_modern(self, source):
        return is_document_source(source["encrypted_native_config"])

    async def lookup_receipt(self, config_id, operation):
        return await self.receipt_lookup(self.db, config_id, operation)

    async def previous_profile(self, key, rollback):
        return await self.archive_lookup(self.db, key.node, key.config_id, key.generation, rollback)

    def archived_entries(self, saved):
        return self.modern_entries(saved["encrypted_native_config"])

    async def compiled_entries(self, source, *, document_v1):
        return await compiled_saved_entries(self.db, source, document_v1=document_v1)

    async def submit(self, key, operation, entries, source):
        publications = decode_xhttp_publications(source["encrypted_xhttp_publications"])
        input_type = BlazeDocumentEditorInput if operation else BlazeNativeEditorInput
        body = input_type(expected_generation=key.generation, expected_revision=key.profile_revision,
                          entries=entries, publications=publications)
        return await self.write_profile(self.db, key.node, body, source_config_id=key.config_id,
                                        source_config_revision=key.config_revision, operation_id=operation)


class BackendProfiles:
    def __init__(self, db):
        self.db = db

    async def lock_running(self, node: str, generation: int):
        running = await lock_running_blaze(self.db, node, generation, editing=True)
        return running is not None and not await replacement_switching(self.db, node)

    async def active(self, node: str):
        return await repository.node_snapshot(self.db, node)

    def protected_legacy(self, profile):
        return repository.legacy_profile_blocks_document_swap(profile)

    async def targets(self):
        return await repository.assignment_targets(self.db)

    async def source(self, config_id: str):
        return await repository.assignment_source(self.db, config_id)

    def is_modern(self, source):
        return is_document_source(source["encrypted_native_config"])

    async def entries(self, source):
        return await compiled_saved_entries(self.db, source, document_v1=True)

    def archived_entries(self, saved):
        return project_record(read_source(saved["encrypted_native_config"]))

    async def candidate(self, profile, entries, revision):
        validate_document_entries(entries, profile["ports"] if profile else {})
        for entry in entries:
            if scoped_vless_listener(entry):
                try:
                    new_managed_tag(entry["name"])
                except ValueError as exc:
                    raise ApplyConflict(
                        "Rename managed XHTTP/REALITY inbound to a portable tag before applying"
                    ) from exc
        if any(scoped_vless_listener(entry) for entry in entries):
            if profile and profile["ports"]:
                raise ApplyConflict("Inbound groups cannot be combined with node-wide public listeners")
            if (await read_blazecore_traffic_accounting(self.db, lock=True)).enabled:
                raise ApplyConflict("BlazeCore traffic accounting does not support inbound groups")
        return await document_profile_payload(self.db, {**(profile or {"ports": {}, "host": None}), "revision": revision + 1,
                                          "encrypted_native_config": encode_source(entries)})

    async def remember_active(self, profile):
        """Keep only the last proven compiled profile. Never archive a rejected candidate."""
        action = active_archive_disposition(profile, is_document_source)
        if action is ArchiveDisposition.PRESERVE:
            return
        document = "node:" + profile["node_uuid"]
        await self.db.execute(delete(history).where(history.c.document == document))
        if action is ArchiveDisposition.CLEAR:
            return
        data = {field: profile[field] for field in ("generation", "source_config_revision", "source_config_id",
                                                  "encrypted_native_config", "encrypted_xhttp_publications")}
        data["tls_references"] = profile.get("tls_references")
        blob = encrypt_private_key(json.dumps({"document": document, "revision": profile["revision"], "data": data}))
        await self.db.execute(insert(history).values(document=document, revision=profile["revision"],
                                               blaze_id=profile["source_config_id"], created_at=datetime.now(UTC),
                                               ciphertext=blob))

    async def previous(self, node, config_id, generation, revision):
        saved = await snapshot(self.db, "node:" + node, revision)
        return saved if owns_rollback_profile(saved, config_id, generation, is_document_source) else None


def _key_match(key: RevisionKey):
    return (plans.c.node_uuid == key.node, plans.c.config_id == key.config_id,
            plans.c.config_revision == key.config_revision, plans.c.profile_revision == key.profile_revision,
            plans.c.generation == key.generation)


class SQLPlans:
    def __init__(self, db):
        self.db = db

    async def has_queued(self, node: str, generation: int):
        return bool(await self.db.scalar(select(plans.c.operation_id).where(
            plans.c.node_uuid == node, plans.c.generation == generation, plans.c.status == "queued",
        ).with_for_update()))

    async def replace_preview(self, key: RevisionKey, operation: str, expires: int, rollback: int | None,
                              candidate: dict):
        await self.db.execute(delete(plans).where(plans.c.node_uuid == key.node))
        await self.db.execute(insert(plans).values(
            node_uuid=key.node, operation_id=operation, config_id=key.config_id, config_revision=key.config_revision,
            profile_revision=key.profile_revision, generation=key.generation, expires=expires,
            status="checking", receipt={"rollback_revision": rollback},
            candidate=encrypt_private_key(json.dumps(candidate, allow_nan=False)),
        ))
        await self.db.commit()

    async def lookup(self, config_id: str, operation: str):
        return (await self.db.execute(select(plans).where(
            plans.c.config_id == config_id, plans.c.operation_id == operation,
        ))).mappings().one_or_none()

    async def replayable(self, key: RevisionKey, operation: str):
        return (await self.db.execute(select(plans).where(
            *_key_match(key), plans.c.operation_id == operation, plans.c.status.in_(("queued", "applied", "error")),
            plans.c.candidate.is_(None) | (plans.c.status == "queued"),
        ))).mappings().one_or_none()

    async def lock_ready(self, key: RevisionKey, operation: str, now: int):
        return (await self.db.execute(select(plans).where(
            *_key_match(key), plans.c.operation_id == operation, plans.c.status == "ready", plans.c.expires >= now,
        ).with_for_update())).mappings().one_or_none()

    def candidate_matches(self, plan, candidate):
        return json.loads(decrypt_private_key(plan["candidate"])) == candidate

    async def queue(self, operation: str):
        await self.db.execute(update(plans).where(plans.c.operation_id == operation).values(status="queued"))

    async def pending(self, node: str, generation: int):
        return (await self.db.execute(select(plans).where(
            plans.c.node_uuid == node, plans.c.generation == generation,
        ))).mappings().one_or_none()

    async def finish(self, node, generation, revision, status, error_code, epoch, native_generation):
        # The caller owns the Node/desired lock. Keep the public receipt until a
        # later preflight supersedes this row, regardless of the initial preview TTL.
        where = (
            plans.c.node_uuid == node, plans.c.generation == generation,
            plans.c.profile_revision == revision - 1, plans.c.status == "queued",
        )
        row = (await self.db.execute(select(plans.c.receipt).where(*where))).one_or_none()
        if row is None:
            return
        receipt = dict(row.receipt or {})
        if error_code:
            receipt["error_code"] = error_code
        if status == "applied" and epoch is not None and native_generation is not None:
            receipt.update(epoch=str(epoch), native_generation=native_generation)
        await self.db.execute(update(plans).where(*where).values(status=status, candidate=None, receipt=receipt))

    async def store_receipt(self, node: str, generation: int, operation: str, status: str, receipt: dict):
        stored = await self.db.scalar(select(plans.c.receipt).where(
            plans.c.node_uuid == node, plans.c.generation == generation, plans.c.operation_id == operation))
        if stored and stored.get("rollback_revision"):
            receipt["rollback_revision"] = stored["rollback_revision"]
        await self.db.execute(update(plans).where(
            plans.c.node_uuid == node, plans.c.generation == generation,
            plans.c.operation_id == operation, plans.c.status == "checking",
        ).values(status=status, receipt=receipt))
        await self.db.commit()
