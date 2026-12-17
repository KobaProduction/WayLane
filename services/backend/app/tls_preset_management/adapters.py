"""SQLAlchemy, TLS cryptography and local Node refresh bindings."""

from datetime import UTC, datetime
from uuid import uuid4

from sqlalchemy import delete, insert, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.composable_presets.adapters import tls_dependency_count
from app.db.acme import acme_orders
from app.db.base import begin_immediate_if_sqlite
from app.db.models import node_agent_blazecore_profiles
from app.db.tls import agent_tls_bindings, tls_bindings, tls_presets
from app.tls_material.adapters.pems import validate_certificate_pair
from app.tls_material.adapters.vault import encrypt_private_key
from app.tls_material.domain import TlsPresetError, generate_service_token, service_token_matches, token_digest

from .application import TlsPresetManagement
from .domain import CertificateMaterial, ManagementError, PresetControlState, ProtectedCertificate, public_summary
from .ports import AgentRefresh


class SqlPresetStore:
    def __init__(self, db: AsyncSession):
        self.db = db

    async def summaries(self) -> list[dict[str, object]]:
        rows = (await self.db.execute(select(tls_presets).order_by(tls_presets.c.name))).mappings().all()
        return [public_summary(row) for row in rows]

    async def metadata(self) -> list[dict[str, object]]:
        columns = (
            tls_presets.c.id, tls_presets.c.name, tls_presets.c.revision,
            tls_presets.c.subject, tls_presets.c.not_after,
        )
        rows = (await self.db.execute(select(*columns).order_by(tls_presets.c.name))).mappings().all()
        return [dict(row) for row in rows]

    async def control_state(self, preset_id: str) -> PresetControlState | None:
        query = select(tls_presets.c.revision, tls_presets.c.webhook_token_hash).where(tls_presets.c.id == preset_id)
        row = (await self.db.execute(query)).mappings().first()
        return PresetControlState(row["revision"], row["webhook_token_hash"]) if row else None

    async def lock_for_delete(self, preset_id: str) -> bool:
        await begin_immediate_if_sqlite(self.db)
        # ACME publishes while holding its order before the TLS row. Match that
        # order, since deleting a TLS preset can SET NULL on that same order.
        await self.db.execute(
            select(acme_orders.c.id).where(acme_orders.c.preset_id == preset_id).with_for_update()
        )
        return await self.db.scalar(
            select(tls_presets.c.id).where(tls_presets.c.id == preset_id).with_for_update()
        ) is not None

    async def create_unique(self, preset_id: str, name: str, certificate: ProtectedCertificate) -> None:
        statement = insert(tls_presets).values(
            id=preset_id, name=name, encrypted_private_key=certificate.encrypted_private_key,
            **certificate.public_values(),
        )
        await self._write_unique(statement)

    async def rename_unique(self, preset_id: str, name: str, updated_at: datetime) -> None:
        statement = update(tls_presets).where(tls_presets.c.id == preset_id).values(name=name, updated_at=updated_at)
        await self._write_unique(statement)

    async def _write_unique(self, statement) -> None:
        try:
            await self.db.execute(statement)
            await self.db.commit()
        except IntegrityError as exc:
            await self.db.rollback()
            raise ManagementError("conflict", "Certificate preset name already exists") from exc

    async def has_classic_bindings(self, preset_id: str) -> bool:
        return await self.db.scalar(
            select(tls_bindings.c.id).where(tls_bindings.c.preset_id == preset_id).limit(1)
        ) is not None

    async def dependent_block_count(self, preset_id: str) -> int:
        return await tls_dependency_count(self.db, preset_id)

    async def has_agent_bindings(self, preset_id: str) -> bool:
        return bool(await self.db.scalar(
            select(agent_tls_bindings.c.node_uuid).where(agent_tls_bindings.c.preset_id == preset_id).limit(1)
        ))

    async def has_blazecore_profiles(self, preset_id: str) -> bool:
        return bool(await self.db.scalar(
            select(node_agent_blazecore_profiles.c.node_uuid)
            .where(node_agent_blazecore_profiles.c.preset_id == preset_id).limit(1)
        ))

    async def delete(self, preset_id: str) -> None:
        await self.db.execute(delete(tls_presets).where(tls_presets.c.id == preset_id))

    async def replace_certificate(
        self, preset_id: str, revision: int, certificate: ProtectedCertificate, updated_at: datetime,
        *, authorized_digest: str | None = None,
    ) -> bool:
        preset = tls_presets.c
        statement = update(tls_presets).where(preset.id == preset_id, preset.revision == revision)
        if authorized_digest is not None:
            statement = statement.where(preset.webhook_token_hash == authorized_digest)
        changed = await self.db.execute(
            statement
            .values(
                encrypted_private_key=certificate.encrypted_private_key,
                revision=revision + 1,
                updated_at=updated_at,
                **certificate.public_values(),
            )
        )
        return changed.rowcount == 1

    async def lock_rotation(self, preset_id: str) -> None:
        await begin_immediate_if_sqlite(self.db)
        # Bind holds a key-share lock. Agree on the bound set before publishing
        # any desired generation for the new certificate.
        await self.db.scalar(select(tls_presets.c.id).where(tls_presets.c.id == preset_id).with_for_update())

    async def store_webhook_digest(self, preset_id: str, digest: str) -> None:
        await self.db.execute(
            update(tls_presets).where(tls_presets.c.id == preset_id).values(webhook_token_hash=digest)
        )

    async def commit(self) -> None:
        await self.db.commit()

    async def rollback(self) -> None:
        await self.db.rollback()


class LocalCertificateProtection:
    def protect(self, material: CertificateMaterial) -> ProtectedCertificate:
        try:
            info = validate_certificate_pair(material.certificate, material.private_key)
            encrypted = encrypt_private_key(material.private_key)
        except TlsPresetError as exc:
            raise ManagementError("invalid_pair", str(exc)) from exc
        return ProtectedCertificate(material.certificate, encrypted, **info)

    def new_webhook_credentials(self) -> tuple[str, str]:
        token = generate_service_token()
        return token, token_digest(token)

    def token_matches(self, token: str, expected_digest: str | None) -> bool:
        return service_token_matches(token, expected_digest)


def tls_preset_management(db: AsyncSession, refresh: AgentRefresh) -> TlsPresetManagement:
    return TlsPresetManagement(
        SqlPresetStore(db), LocalCertificateProtection(), refresh,
        now=lambda: datetime.now(UTC), new_id=lambda: str(uuid4()),
    )
