"""One transactional, owner-constrained Passkey deletion."""

from sqlalchemy import delete, select

from app.db import AsyncSession
from app.db.models import Admin, AdminPasskey


class SQLPasskeyRemoval:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def admin_exists(self, admin_id: int) -> bool:
        return await self.db.scalar(select(Admin.id).where(Admin.id == admin_id)) is not None

    async def delete_owned(self, admin_id: int, passkey_id: int) -> bool:
        result = await self.db.execute(
            delete(AdminPasskey)
            .where(AdminPasskey.id == passkey_id, AdminPasskey.admin_id == admin_id)
            .execution_options(synchronize_session=False)
        )
        return result.rowcount == 1

    async def commit(self) -> None:
        await self.db.commit()

    async def rollback(self) -> None:
        await self.db.rollback()
