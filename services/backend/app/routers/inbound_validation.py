from fastapi import HTTPException


async def require_runtime_inbounds(tags: list[str | None], available: set[str]) -> None:
    for tag in tags:
        if tag not in available:
            raise HTTPException(status_code=400, detail=f"{tag} not found")
