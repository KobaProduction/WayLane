from app.core_mutation.domain import CoreEditConflict, CoreEditDraft, PreparedCoreEdit
from app.core_mutation.ports import CoreEditConstraints


class CoreEditAdmission:
    def __init__(self, constraints: CoreEditConstraints) -> None:
        self.constraints = constraints

    async def prepare[Engine: str](self, draft: CoreEditDraft[Engine]) -> PreparedCoreEdit[Engine]:
        identifier, engine, document = draft.core_id, draft.engine, draft.document
        if engine != draft.current_engine:
            # A desired Node assignment takes precedence over preset bindings.
            await self.constraints.ensure_unassigned(identifier)
            if await self.constraints.has_managed_presets(identifier):
                raise CoreEditConflict("Cannot change core backend type while managed Xray presets are attached")
        elif engine == "xray":
            # Managed presets retain ownership of their protected fields.
            document = await self.constraints.project_managed_xray_fields(identifier, document)
        await self.constraints.ensure_managed_inbounds(
            identifier, document, requires_xray_shape="xray" in (draft.current_engine, engine),
        )
        return PreparedCoreEdit(engine, document)
