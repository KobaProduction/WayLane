from fastapi import HTTPException

from app.core_runtime.adapters.registry import core_manager


async def require_runtime_inbounds(tags: list[str | None]) -> None:
    for tag in tags:
        if tag not in await core_manager.get_inbounds():
            raise HTTPException(status_code=400, detail=f"{tag} not found")
