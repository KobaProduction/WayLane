"""Load the deployment signing key shared by admin sessions and public subscription identities."""

from aiocache import cached

from app.db import GetDB
from app.db.crud.general import get_jwt_secret_key


@cached()
async def get_secret_key() -> str:
    async with GetDB() as db:
        return await get_jwt_secret_key(db=db)
