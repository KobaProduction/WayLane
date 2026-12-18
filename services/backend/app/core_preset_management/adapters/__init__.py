"""SQL persistence and protected Core projection for classic managed presets."""

from collections.abc import Awaitable, Callable
from copy import deepcopy
from uuid import uuid4

from sqlalchemy import delete, insert, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core_preset_management.adapters.material import build_preset
from app.core_preset_management.domain import (
    SHARED_SOURCE_KEY,
    BindingRequest,
    CorePresetError,
    PresetBinding,
    PresetBindingConflict,
    PresetCore,
    PresetHasReferences,
    PresetNameConflict,
    PresetReference,
    PresetRevision,
    PresetRevisionConflict,
    PresetTargetInvalid,
    find_inbound as _find_inbound,
    project_public_config,
    validate_reality_reference,
    validate_reality_security,
)
from app.core_runtime.adapters.keypair import get_x25519_public_key
from app.core_runtime.adapters.registry import core_manager
from app.db.core_presets import core_preset_bindings, core_presets
from app.db.crud.core import (
    CoreRevisionConflict,
    begin_core_projection_command,
    lock_core_config_for_projection,
    stage_core_config_revision,
)
from app.db.models import CoreConfig, node_agent_xray_desired
from app.tls_material.domain import TlsPresetError


def prepare_public_binding(
    core: CoreConfig, kind: str, tag: str, preset_id: str, data: dict, *, config: dict | None = None
):
    try:
        projected = project_public_config(core.config if config is None else config, kind, tag, preset_id, data)
        if kind == "routing":
            valid_outbounds = {out.get("tag") for out in projected.get("outbounds", [])}
            for rule in projected.get("routing", {}).get("rules", []):
                if isinstance(rule, dict) and rule.get("outboundTag") and rule["outboundTag"] not in valid_outbounds:
                    raise CorePresetError("Routing references an unknown outbound tag")
        validated = core_manager.validate_core(
            projected, core.exclude_inbound_tags, core.fallbacks_inbound_tags, core.type
        )
    except (CorePresetError, ValueError, TypeError) as exc:
        raise PresetTargetInvalid(str(exc)) from exc
    return projected, validated


async def _stage_preset_projection(db: AsyncSession, core: CoreConfig, config: dict) -> None:
    try:
        await stage_core_config_revision(db, core, core.revision, {"config": config})
        await db.refresh(core)
    except CoreRevisionConflict as exc:
        raise PresetRevisionConflict("Core configuration changed; reload before applying preset changes") from exc
    except IntegrityError as exc:
        raise PresetBindingConflict("Concurrent Core projection change") from exc


class SqlPresetAssignmentReader:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def begin(self) -> None:
        await begin_core_projection_command(self.db)

    async def has_persisted_assignment(self, core_ids: list[int]) -> bool:
        result = await self.db.execute(
            select(node_agent_xray_desired.c.node_uuid)
            .where(node_agent_xray_desired.c.source_core_id.in_(core_ids))
            .limit(1)
        )
        return result.first() is not None


class SqlCorePresetBindingStore(SqlPresetAssignmentReader):
    def __init__(
        self, db: AsyncSession, refresh: Callable[[CoreConfig, object], Awaitable[None]], *, private_key: str = ""
    ) -> None:
        super().__init__(db)
        self._refresh = refresh
        self._private_key = private_key
        self._public_data = None
        self._core: CoreConfig | None = None
        self._projected = None
        self._validated = None

    @property
    def core(self) -> CoreConfig:
        assert self._core is not None
        return self._core

    async def lock_preset_kind(self, preset_id: str) -> str | None:
        row = (await self.db.execute(
            select(core_presets.c.kind, core_presets.c.public_data, core_presets.c.encrypted_secret)
            .where(core_presets.c.id == preset_id)
            .with_for_update()
        )).one_or_none()
        if row is None:
            return None
        self._public_data = row.public_data
        if SHARED_SOURCE_KEY in self._public_data:
            from .portable import verified_portable_material

            await verified_portable_material(self.db, row.kind, self._public_data, row.encrypted_secret, lock=True)
        return row.kind

    async def lock_core_target(self, core_id: int) -> PresetCore | None:
        self._core = await lock_core_config_for_projection(self.db, core_id)
        if self._core is None:
            return None
        return PresetCore(self.core.id, self.core.type)

    def prepare_binding(self, kind: str, target: BindingRequest) -> None:
        portable = SHARED_SOURCE_KEY in self._public_data
        if (portable or target.expected_core_revision is not None) and target.expected_core_revision != self.core.revision:
            raise PresetRevisionConflict("Core configuration changed; reload before binding")
        self._projected, self._validated = prepare_public_binding(
            self.core, kind, target.inbound_tag, target.preset_id, self._public_data
        )

    def prepare_manual_reality(self, inbound_tag: str, binding: PresetBinding) -> None:
        core = self.core
        config = deepcopy(core.config)
        try:
            if not get_x25519_public_key(self._private_key):
                raise CorePresetError("Invalid replacement REALITY private key")
            inbound = _find_inbound(config, inbound_tag)
            stream = inbound.get("streamSettings") or {}
            validate_reality_security(stream.get("security"))
            settings = stream.get("realitySettings") or {}
            validate_reality_reference(settings.get("waylanePresetId"), binding.preset_id)
            for key in ("waylanePresetId", "publicKey", "mldsa65Seed", "mldsa65Verify"):
                settings.pop(key, None)
            settings["privateKey"] = self._private_key
            self._validated = core_manager.validate_core(
                config, core.exclude_inbound_tags, core.fallbacks_inbound_tags, core.type,
            )
        except (CorePresetError, ValueError, TypeError) as exc:
            raise PresetTargetInvalid(str(exc)) from exc
        self._projected = config

    async def lookup_binding(self, core_id: int, kind: str, inbound_tag: str) -> PresetBinding | None:
        row = (await self.db.execute(
            select(core_preset_bindings.c.id, core_preset_bindings.c.preset_id).where(
                core_preset_bindings.c.core_id == core_id,
                core_preset_bindings.c.kind == kind,
                core_preset_bindings.c.inbound_tag == inbound_tag,
            )
        )).one_or_none()
        return PresetBinding(row.id, row.preset_id) if row is not None else None

    async def _binding_write(self, statement) -> None:
        try:
            result = await self.db.execute(statement)
        except IntegrityError as exc:
            raise PresetBindingConflict("Concurrent binding modification") from exc
        if result.rowcount != 1:
            raise PresetBindingConflict("Concurrent binding modification")

    async def change_binding(self, binding_id: str, preset_id: str) -> None:
        await self._binding_write(
            update(core_preset_bindings).where(core_preset_bindings.c.id == binding_id).values(preset_id=preset_id)
        )

    async def insert_binding(self, kind: str, target: BindingRequest) -> str:
        binding_id = str(uuid4())
        await self._binding_write(
            insert(core_preset_bindings).values(
                id=binding_id,
                core_id=target.core_id,
                preset_id=target.preset_id,
                kind=kind,
                inbound_tag=target.inbound_tag,
            )
        )
        return binding_id

    async def remove_binding(self, binding_id: str) -> None:
        await self._binding_write(delete(core_preset_bindings).where(core_preset_bindings.c.id == binding_id))

    async def stage_core_projection(self) -> None:
        await _stage_preset_projection(self.db, self.core, self._projected)

    async def commit_binding(self) -> None:
        try:
            await self.db.commit()
        except IntegrityError as exc:
            raise PresetBindingConflict("Concurrent binding modification") from exc

    async def rollback(self) -> None:
        await self.db.rollback()

    async def refresh_core(self) -> None:
        await self._refresh(self.core, self._validated)


class SqlCorePresetCatalogStore(SqlPresetAssignmentReader):
    def __init__(
        self, db: AsyncSession, refresh: Callable[[CoreConfig, object], Awaitable[None]], *, payload: dict | None = None
    ) -> None:
        super().__init__(db)
        self._refresh = refresh
        self._payload = payload if payload is not None else {}
        self._public_data: dict = {}
        self._readonly_source = False
        self._cipher: str | None = None
        self._cores: dict[int, CoreConfig] = {}
        self._projected: dict[int, tuple[dict, object]] = {}

    def compile_material(self, kind: str) -> dict:
        if self._readonly_source:
            raise PresetTargetInvalid("Pinned reusable material cannot be replaced through the legacy preset editor")
        try:
            self._public_data, self._cipher = build_preset(kind, self._payload)
        except (CorePresetError, TlsPresetError, ValueError) as exc:
            raise PresetTargetInvalid(str(exc)) from exc
        return self._public_data

    async def _unique_write(self, statement):
        try:
            return await self.db.execute(statement)
        except IntegrityError as exc:
            raise PresetNameConflict("Preset name already exists within kind") from exc

    async def add(self, name: str, kind: str) -> str:
        preset_id = str(uuid4())
        await self._unique_write(insert(core_presets).values(
            id=preset_id, kind=kind, name=name, public_data=self._public_data, encrypted_secret=self._cipher
        ))
        return preset_id

    async def rename(self, preset_id: str, name: str, expected_revision: int) -> bool:
        result = await self._unique_write(
            update(core_presets)
            .where(core_presets.c.id == preset_id, core_presets.c.revision == expected_revision)
            .values(name=name, revision=core_presets.c.revision + 1)
        )
        return result.rowcount == 1

    async def exists(self, preset_id: str) -> bool:
        result = await self.db.execute(select(core_presets.c.id).where(core_presets.c.id == preset_id))
        return result.first() is not None

    async def lock_revision(self, preset_id: str) -> PresetRevision | None:
        result = await self.db.execute(
            select(core_presets.c.kind, core_presets.c.revision, core_presets.c.public_data)
            .where(core_presets.c.id == preset_id).with_for_update()
        )
        row = result.one_or_none()
        self._readonly_source = row is not None and SHARED_SOURCE_KEY in row.public_data
        return PresetRevision(row.kind, row.revision) if row is not None else None

    async def references(self, preset_id: str, *, lock: bool = False) -> list[PresetReference]:
        query = (
            select(core_preset_bindings)
            .where(core_preset_bindings.c.preset_id == preset_id)
            .order_by(core_preset_bindings.c.core_id, core_preset_bindings.c.inbound_tag)
        )
        result = await self.db.execute(query.with_for_update(read=True) if lock else query)
        return [PresetReference(row.core_id, row.inbound_tag) for row in result.all()]

    async def lock_core_target(self, core_id: int) -> PresetCore | None:
        core = await lock_core_config_for_projection(self.db, core_id)
        if core is None:
            return None
        self._cores[core.id] = core
        return PresetCore(core.id, core.type)

    def prepare_replacement(self, preset_id: str, kind: str, reference: PresetReference) -> None:
        current = self._projected.get(reference.core_id)
        self._projected[reference.core_id] = prepare_public_binding(
            self._cores[reference.core_id],
            kind,
            reference.inbound_tag,
            preset_id,
            self._public_data,
            config=current[0] if current is not None else None,
        )

    async def replace(self, preset_id: str, name: str) -> None:
        await self._unique_write(
            update(core_presets)
            .where(core_presets.c.id == preset_id)
            .values(
                name=name, public_data=self._public_data, encrypted_secret=self._cipher,
                revision=core_presets.c.revision + 1,
            )
        )

    async def stage_replacement_projections(self) -> None:
        for core_id, (config, _) in self._projected.items():
            await _stage_preset_projection(self.db, self._cores[core_id], config)

    async def has_reference(self, preset_id: str) -> bool:
        result = await self.db.execute(
            select(core_preset_bindings.c.id).where(core_preset_bindings.c.preset_id == preset_id).limit(1)
        )
        return result.first() is not None

    async def remove(self, preset_id: str) -> None:
        try:
            await self.db.execute(delete(core_presets).where(core_presets.c.id == preset_id))
        except IntegrityError as exc:
            raise PresetHasReferences("Preset is attached to a core; remove its managed references first") from exc

    async def commit_unique(self) -> None:
        try:
            await self.db.commit()
        except IntegrityError as exc:
            raise PresetNameConflict("Preset name already exists within kind") from exc

    async def commit(self) -> None:
        try:
            await self.db.commit()
        except IntegrityError as exc:
            raise PresetHasReferences("Preset is attached to a core; remove its managed references first") from exc

    async def rollback(self) -> None:
        await self.db.rollback()

    async def refresh_replaced_cores(self) -> None:
        for core_id, (_, validated) in self._projected.items():
            await self._refresh(self._cores[core_id], validated)
