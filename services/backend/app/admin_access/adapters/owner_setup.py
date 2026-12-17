"""SQL and redacted projection for the owner setup application boundary."""
from collections.abc import Awaitable, Callable

from app.admin_access.domain.owner_setup import OwnerAction, SetupFailure, SetupOutcome
from app.db import AsyncSession
from app.db.crud.admin import (
    OwnerUpgradeError,
    build_admin_details,
    create_admin,
    get_owner,
    owner_exists,
    remove_admin,
    update_owner_password,
    upgrade_admin_to_owner,
)
from app.db.models import Admin
from app.models.admin import AdminCreate, AdminDetails


class SQLOwnerSetup:
    def __init__(
        self,
        db: AsyncSession,
        consume: Callable[[OwnerAction], Awaitable[None]],
        *,
        username: str | None = None,
        password: str | None = None,
    ):
        self.db = db
        self.consume_key = consume
        self.username = username
        self._password = password

    async def owner(self) -> Admin | None:
        return await get_owner(self.db)

    async def owner_exists(self) -> bool:
        return await owner_exists(self.db)

    async def consume(self, action: OwnerAction) -> None:
        await self.consume_key(action)

    async def create(self) -> Admin:
        return await create_admin(self.db, AdminCreate(username=self.username, password=self._password, role_id=1))

    async def reset(self, owner: Admin) -> Admin:
        return await update_owner_password(self.db, owner, self._password)

    async def delete(self, owner: Admin) -> None:
        await remove_admin(self.db, owner)

    async def upgrade(self) -> Admin:
        try:
            return await upgrade_admin_to_owner(self.db, self.username)
        except OwnerUpgradeError as exc:
            outcome = SetupOutcome.NOT_FOUND if exc.detail == "admin not found" else SetupOutcome.INVALID
            raise SetupFailure(outcome, exc.detail) from exc

    def view(self, owner: Admin) -> AdminDetails:
        return build_admin_details(owner, include_loaded_metrics=True)
