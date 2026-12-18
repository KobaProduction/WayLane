from typing import Protocol

from .domain import CoreDocument


class CoreEditConstraints(Protocol):
    async def ensure_unassigned(self, core_id: int) -> None: ...

    async def has_managed_presets(self, core_id: int) -> bool: ...

    async def project_managed_xray_fields(self, core_id: int, config: CoreDocument) -> CoreDocument: ...

    async def ensure_managed_inbounds(
        self, core_id: int, config: CoreDocument, *, requires_xray_shape: bool,
    ) -> None: ...
