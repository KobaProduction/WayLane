"""SQL edge for edits to a Node's protected BlazeCore document."""

import json
from datetime import UTC, datetime

from sqlalchemy import insert, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.blazecore_control.domain.release import BLAZE_MAX_GENERATION
from app.blazecore_native_gate.adapters.document import (
    BLAZE_DOCUMENT_CAPABILITY,
    BLAZE_NATIVE_CAPABILITY,
    BlazeNativeEditorInput,
    decode_native_entries,
    validate_document_entries,
    validate_native_entries,
)
from app.blazecore_native_gate.application import NativeProfileEdit
from app.blazecore_native_gate.domain import Compiled, Conflict, Current, Edit, Replacement
from app.blazecore_replacement.adapters.guard import replacement_switching
from app.blazecore_usage.adapters import invalidate_blaze_billing, lock_running_blaze
from app.blazecore_xhttp.adapters import (
    decode_xhttp_publications,
    encode_xhttp_publications,
    validate_xhttp_publications,
)
from app.db.models import node_agent_blazecore_profiles, node_agent_registrations
from app.tls_material.adapters.vault import encrypt_private_key


async def read_native_editor(db: AsyncSession, node_uuid: str) -> dict:
    row = (
        (await db.execute(select(node_agent_blazecore_profiles).where(
            node_agent_blazecore_profiles.c.node_uuid == node_uuid
        ))).mappings().one_or_none()
    )
    try:
        entries = decode_native_entries(row["encrypted_native_config"] if row else None)
        publications = decode_xhttp_publications(row["encrypted_xhttp_publications"] if row else None)
        validate_xhttp_publications(entries, publications)
    except ValueError:
        raise Conflict("Protected native configuration is unavailable") from None
    return {"revision": row["revision"] if row else 0, "entries": entries,
            "publications": [item.model_dump() for item in publications]}


class _NativeProfileStore:
    def __init__(self, db: AsyncSession):
        self.db = db
        self.old = None
        self.rollback_refs = None

    async def lock_running(self, node: str, generation: int):
        running = await lock_running_blaze(self.db, node, generation, editing=True)
        return running is not None and not await replacement_switching(self.db, node)

    async def capabilities(self, node: str):
        return await self.db.scalar(select(node_agent_registrations.c.capabilities).where(
            node_agent_registrations.c.node_uuid == node,
        ))

    async def lock_profile(self, node: str):
        table = node_agent_blazecore_profiles
        self.old = (await self.db.execute(select(table).where(table.c.node_uuid == node).with_for_update())
                    ).mappings().one_or_none()
        return Current(self.old["revision"], self.old["last_error"]) if self.old else None

    async def reject_queued(self, node: str, generation: int):
        from app.core_configs_catalog.adapters.apply_plan import reject_queued

        await reject_queued(self.db, node, generation)

    def has_document(self):
        from app.core_configs_catalog.adapters.document import is_document_source

        return bool(self.old and is_document_source(self.old.get("encrypted_native_config")))

    def compile(self, edit: Edit):
        ports = self.old["ports"] if self.old else {}
        if edit.checked:
            from app.core_configs_catalog.adapters.document import encode_source

            names = validate_document_entries(edit.entries, ports)
            return Compiled(names, encode_source(edit.entries))
        names = validate_native_entries(edit.entries, ports)
        protected = encrypt_private_key(json.dumps(
            edit.entries, ensure_ascii=False, separators=(",", ":"), sort_keys=True, allow_nan=False,
        )) if edit.entries else None
        return Compiled(names, protected)

    async def consume(self, edit: Edit, revision: int):
        from app.core_configs_catalog.adapters.apply_plan import consume, lookup, previous_profile

        plan = await lookup(self.db, edit.source_config, edit.operation_id)
        if plan and (rollback := plan.get("rollback_revision")):
            saved = await previous_profile(self.db, edit.node, edit.source_config, edit.generation, rollback)
            self.rollback_refs = saved.get("tls_references") or []

        return await consume(
            self.db, edit.node, edit.operation_id, self.old, edit.entries, edit.source_config,
            edit.source_revision, edit.generation, revision,
        )

    def compile_publications(self, edit: Edit):
        validate_xhttp_publications(edit.entries, edit.publications)
        return encode_xhttp_publications(edit.publications)

    async def save(self, edit: Edit, replacement: Replacement, *, exists: bool):
        from app.tls_material.adapters.blaze import deployment_references

        table = node_agent_blazecore_profiles
        refs = self.rollback_refs
        if refs is None:
            refs = await deployment_references(self.db, edit.source_config, replacement.source_revision)
        fields = {"tls_references": refs, "tls_refresh_at": None, "tls_refresh_operation": None,
                  "source_config_id": edit.source_config, "source_config_revision": replacement.source_revision,
                  "revision": replacement.revision, "encrypted_native_config": replacement.native,
                  "encrypted_xhttp_publications": replacement.publications,
                  "xhttp_publications_revision": replacement.revision if replacement.publications else None,
                  "native_summary": replacement.summary, "status": "pending", "last_error": None,
                  "epoch": None, "native_generation": None, "reported_at": None, "updated_at": datetime.now(UTC)}
        if exists:
            await self.db.execute(update(table).where(table.c.node_uuid == edit.node).values(**fields))
        else:
            await self.db.execute(insert(table).values(node_uuid=edit.node, generation=edit.generation,
                                                      host=None, ports={}, preset_id=None,
                                                      certificate_revision=None, **fields))

    async def invalidate_billing(self, node: str):
        await invalidate_blaze_billing(self.db, node)

    async def commit(self):
        await self.db.commit()


async def set_native_editor(
    db: AsyncSession, node_uuid: str, body: BlazeNativeEditorInput, *,
    source_config_id: str | None = None, source_config_revision: int | None = None,
    operation_id: str | None = None,
) -> dict:
    service = NativeProfileEdit(
        _NativeProfileStore(db), BLAZE_MAX_GENERATION, BLAZE_DOCUMENT_CAPABILITY, BLAZE_NATIVE_CAPABILITY,
    )
    edit = Edit(node_uuid, body.expected_generation, body.expected_revision, body.entries, body.publications,
                source_config_id, source_config_revision, operation_id)
    return await service.run(edit)
