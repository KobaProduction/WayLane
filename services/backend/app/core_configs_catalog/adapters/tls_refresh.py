"""Recheck a certificate-only update against the exact deployed document."""

from datetime import timedelta

from sqlalchemy import select, update

from app.blazecore_apply.application import RENEWAL_RETRY_SECONDS, CertificateRenewal
from app.blazecore_usage.adapters import invalidate_blaze_billing
from app.core_configs_catalog.adapters import apply_plan
from app.core_configs_catalog.adapters.document import encode_source, modern_entries
from app.core_configs_catalog.adapters.preset_overlays import apply_overlay
from app.db.models import node_agent_blazecore_profiles as profiles
from app.db.tls import tls_presets
from app.tls_material.adapters.vault import decrypt_private_key


async def due_profiles(db, now):
    fields = profiles.c
    query = select(fields.node_uuid, fields.generation).where(
        fields.tls_refresh_at <= now, fields.status == "applied",
    ).order_by(fields.tls_refresh_at, fields.node_uuid).limit(16)
    return (await db.execute(query)).all()


class SqlCertificateStore:
    def __init__(self, db, now):
        self.db = db
        self.now = now

    async def lock_due(self, node, generation):
        fields = profiles.c
        query = select(profiles).where(
            fields.node_uuid == node, fields.generation == generation,
            fields.status == "applied", fields.tls_refresh_at <= self.now,
        ).with_for_update()
        return (await self.db.execute(query)).mappings().one_or_none()

    async def schedule(self, node, delay, *, operation=None):
        due = self.now + timedelta(seconds=delay) if delay is not None else None
        values = {"tls_refresh_at": due}
        if operation is not None or due is None:
            values["tls_refresh_operation"] = operation
        await self.db.execute(update(profiles).where(profiles.c.node_uuid == node).values(**values))

    async def renewed_entries(self, profile):
        refs = profile["tls_references"]
        entries = modern_entries(profile["encrypted_native_config"])
        fields = tls_presets.c
        query = select(fields.id, fields.certificate_pem, fields.encrypted_private_key).where(
            fields.id.in_({ref["id"] for ref in refs}),
        )
        pairs = {key: {"cert": cert, "key": decrypt_private_key(cipher)} for key, cert, cipher in await self.db.execute(query)}
        renewed = entries
        for ref in refs:
            renewed = apply_overlay(renewed, pointer=ref["pointer"], mode="merge", material=pairs[ref["id"]])
        return renewed if renewed != entries else None

    async def publish(self, key, profile, entries):
        revision = key.profile_revision + 1
        await self.db.execute(update(profiles).where(profiles.c.node_uuid == key.node).values(
            revision=revision, status="pending", encrypted_native_config=encode_source(entries),
            xhttp_publications_revision=revision if profile["encrypted_xhttp_publications"] else None,
            epoch=None, native_generation=None, last_error=None, reported_at=None, updated_at=self.now,
            tls_refresh_operation=None, tls_refresh_at=None,
        ))
        await invalidate_blaze_billing(self.db, key.node)


async def defer_profile(db, now, node, generation):
    fields = profiles.c
    await db.execute(update(profiles).where(
        fields.node_uuid == node, fields.generation == generation, fields.tls_refresh_at <= now,
    ).values(tls_refresh_at=now + timedelta(seconds=RENEWAL_RETRY_SECONDS)))


async def refresh_profile(db, now, node, generation):
    renewal = CertificateRenewal(apply_plan.checked_apply(db), SqlCertificateStore(db, now))
    await renewal.refresh(node, generation)
