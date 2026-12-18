import json

from sqlalchemy import select

from app.core_deletion.adapters import SqlCoreAssignmentReader
from app.core_deletion.application import CoreDeletionGuard
from app.core_deletion.domain import CoreStillAssigned
from app.core_mutation.domain import CoreEditConflict, CorePresetProjectionRejected
from app.core_preset_management.adapters.material import project_bound_core_config
from app.core_runtime.ports import AbstractCore
from app.db import AsyncSession
from app.db.core_presets import core_preset_bindings
from app.xray_admission_projection.adapters import ensure_assigned_editor_core_compatible
from app.xray_admission_projection.domain import ManagedSubscriptionError


class SqlCoreEditConstraints:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def ensure_unassigned(self, core_id: int) -> None:
        try:
            await CoreDeletionGuard(SqlCoreAssignmentReader(self.db)).ensure_unassigned([core_id])
        except CoreStillAssigned as exc:
            raise CoreEditConflict(str(exc)) from exc

    async def has_managed_presets(self, core_id: int) -> bool:
        result = await self.db.execute(
            select(core_preset_bindings.c.id).where(core_preset_bindings.c.core_id == core_id).limit(1)
        )
        return result.first() is not None

    async def project_managed_xray_fields(self, core_id: int, config: dict) -> dict:
        try:
            return await project_bound_core_config(self.db, core_id, config)
        except ValueError as exc:
            raise CorePresetProjectionRejected(str(exc)) from exc

    async def ensure_managed_inbounds(self, core_id: int, config: dict, *, requires_xray_shape: bool) -> None:
        try:
            await ensure_assigned_editor_core_compatible(
                self.db, core_id, config, requires_xray_shape=requires_xray_shape,
            )
        except ManagedSubscriptionError as exc:
            raise CoreEditConflict(str(exc)) from exc


def node_facing(core: AbstractCore | None) -> dict | None:
    """What nodes receive for a core: its type, config and excluded inbound tags."""
    if core is None:
        return None
    return {
        "type": core.type,
        "config": json.loads(core.to_str()),
        "exclude": sorted(getattr(core, "exclude_inbound_tags", None) or []),
    }
