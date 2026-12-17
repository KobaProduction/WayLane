from app.core_mutation.domain import CoreEditConflict
from app.core_mutation.ports import CoreEditConstraints


class CoreEditAdmission:
    def __init__(self, constraints: CoreEditConstraints) -> None:
        self.constraints = constraints

    async def prepare(
        self, core_id: int, current_type: str | None, requested_type: str | None, config: dict
    ) -> dict:
        if requested_type not in (None, current_type):
            # A desired Node assignment takes precedence over preset bindings.
            await self.constraints.ensure_unassigned(core_id)
            if await self.constraints.has_managed_presets(core_id):
                raise CoreEditConflict("Cannot change core backend type while managed Xray presets are attached")
        elif current_type in (None, "xray"):
            # Managed presets retain ownership of their protected fields.
            config = await self.constraints.project_managed_xray_fields(core_id, config)
        await self.constraints.ensure_managed_inbounds(core_id, config)
        return config
