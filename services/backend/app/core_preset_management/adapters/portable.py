"""Create a pinned Xray projection without duplicating protected source material."""

import hmac
import json
from dataclasses import dataclass, field
from hashlib import sha256

from sqlalchemy.ext.asyncio import AsyncSession

from app.composable_presets.adapters import repository, resolve_for_node
from app.composable_presets.domain.semantics import PORTABLE_SLOTS, RealityPreset, VlessPreset, parse_portable
from app.core_preset_management.application import CorePresetCatalog
from app.core_preset_management.domain import SHARED_SOURCE_KEY, PresetRevisionConflict, PresetTargetInvalid
from app.db.crud.core import begin_core_projection_command
from app.tls_material.adapters.vault import decrypt_private_key, encrypt_private_key
from app.tls_material.domain import TlsPresetError

from . import SqlCorePresetCatalogStore
from .material import preset_material


@dataclass(frozen=True)
class SourceProjection:
    kind: str
    public: dict
    secret: dict | None = field(repr=False)
    fingerprint: str = field(repr=False)


def _payload(kind: str, value: object) -> tuple[str, dict]:
    material = parse_portable(kind, value)
    if isinstance(material, RealityPreset):
        return "reality", {"private_key": material.private_key, "short_ids": list(material.short_ids)}
    if isinstance(material, VlessPreset):
        return "vless", {"decryption": material.decryption, "encryption": material.encryption}
    rules = [{"type": "field", "domain": [f"full:{name}" for name in rule.domains],
              "outboundTag": "direct" if rule.action == "direct" else "block"} for rule in material.rules]
    return "routing", {"routing": {"rules": rules}}


async def _projection(db: AsyncSession, identifier: str, revision: int, *, lock: bool) -> SourceProjection:
    row = await repository.read_block(db, identifier, lock=lock)
    if row is None or row["revision"] != revision:
        raise PresetRevisionConflict("Reusable block revision changed; select its current revision")
    if row["schema_version"] != 1 or row["engine"] != "any" or row["kind"] not in PORTABLE_SLOTS:
        raise PresetTargetInvalid("Block has no supported Xray projection")
    reference = f"%preset:block:{identifier}@{revision}%"
    try:
        expanded = await resolve_for_node(db, reference, "xray", lock=lock)
        kind, payload = _payload(row["kind"], expanded)
        public, secret = preset_material(kind, payload)
    except ValueError as exc:
        raise PresetTargetInvalid("Reusable block is invalid for Xray") from exc
    fingerprint = sha256(json.dumps(expanded, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    return SourceProjection(kind, public, secret, fingerprint)


class SqlPinnedPresetCatalog(SqlCorePresetCatalogStore):
    def __init__(self, db, refresh, projection: SourceProjection, identifier: str, revision: int):
        super().__init__(db, refresh)
        self.projection = projection
        self.ref = {"id": identifier, "revision": revision}

    def compile_material(self, kind: str) -> dict:
        if kind != self.projection.kind:
            raise PresetTargetInvalid("Block does not match Xray preset kind")
        self._public_data = {**self.projection.public, SHARED_SOURCE_KEY: self.ref}
        # Store proof of the resolved dependency graph, not the decryption/private key.
        try:
            self._cipher = encrypt_private_key(self.projection.fingerprint)
        except TlsPresetError as exc:
            raise PresetTargetInvalid("Protected preset storage is unavailable") from exc
        return self._public_data


async def create_pinned_projection(db, refresh, name: str, identifier: str, revision: int):
    await begin_core_projection_command(db)
    projection = await _projection(db, identifier, revision, lock=True)
    return await CorePresetCatalog(SqlPinnedPresetCatalog(db, refresh, projection, identifier, revision)).create(
        name, projection.kind,
    )


async def verified_portable_material(
    db: AsyncSession, kind: str, public: dict, sealed: str, *, lock: bool = False,
) -> dict | None:
    ref = public[SHARED_SOURCE_KEY]
    proof = decrypt_private_key(sealed)
    actual = await _projection(db, ref["id"], ref["revision"], lock=lock)
    expected_public = {key: value for key, value in public.items() if key != SHARED_SOURCE_KEY}
    if kind != actual.kind or expected_public != actual.public or not hmac.compare_digest(proof, actual.fingerprint):
        raise PresetRevisionConflict("Pinned reusable preset dependencies changed; create a new pinned projection")
    return actual.secret
