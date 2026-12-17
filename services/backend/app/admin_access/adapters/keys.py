"""Request-local SQL and notification adapter; only explicit issue/rotate views reveal a secret."""
from collections.abc import Awaitable, Callable

from sqlalchemy.exc import IntegrityError

from app.admin_access.domain.keys import Actor, Key, KeyFailure, Kind, NewKey
from app.db.crud import api_key as records
from app.db.crud.admin import build_admin_details, get_admin_by_id
from app.models.admin_role import RolePermissions
from app.models.api_key import APIKeyCreateResponse, APIKeyResponse
from app.notification_delivery.adapters.events import create_api_key, modify_api_key, remove_api_key
from app.observability.adapters.logging import get_logger

logger = get_logger("AdminAPIKeys")


def principal(admin) -> Actor:
    ceiling = admin.role.permissions.model_dump(exclude_none=True) if admin.role and not admin.is_owner else {}
    return Actor(admin.id, admin.is_owner, admin.custom_api_key_id, ceiling)


class SQLKeys:
    def __init__(self, db, admin):
        self.db = db
        self.username = admin.username
        self.rows = {}
        self.target_names = {}
        self._issued = {}

    def record(self, row) -> Key:
        self.rows[row.id] = row
        return Key(row.id, row.admin_id, row.name, row.inherit_permissions)

    def view(self, key_id: int) -> APIKeyResponse:
        return APIKeyResponse.model_validate(self.rows[key_id])

    def issued(self, key_id: int) -> APIKeyCreateResponse:
        return APIKeyCreateResponse(**self.view(key_id).model_dump(), api_key=self._issued.pop(key_id))

    def stored_grants(self, key_id: int) -> dict:
        return RolePermissions.model_validate(self.rows[key_id].permissions).model_dump(exclude_none=True)

    async def get(self, key_id: int) -> Key | None:
        row = await records.get_api_key_by_id(self.db, key_id)
        return self.record(row) if row is not None else None

    async def get_many(self, ids: list[int]) -> list[Key]:
        return [self.record(row) for row in await records.get_api_keys_by_ids(self.db, ids)]

    async def query(self, admin_id, fields):
        rows, total = await records.get_api_keys(self.db, admin_id=admin_id, **fields)
        return [self.record(row).id for row in rows], total

    async def target(self, admin_id: int) -> Actor | None:
        admin = await get_admin_by_id(self.db, admin_id, load_users=False, load_usage_logs=False, load_role=True)
        if admin is None:
            return None
        self.target_names[admin_id] = admin.username
        return principal(build_admin_details(admin))

    async def issue(self, target: int, command: NewKey) -> int:
        try:
            secret, row = await records.insert_key_record(
                self.db, admin_id=target, name=command.name, note=command.note,
                inherit=command.inherit, permissions=command.permissions, expires=command.expires,
            )
            await self.db.commit()
        except IntegrityError as exc:
            await self.db.rollback()
            raise KeyFailure(Kind.CONFLICT, "API key already exists") from exc
        key = self.record(row)
        self._issued[key.id] = secret
        await self._notify_secret_change("issuance", create_api_key, key.id, lambda: self.target_names[target])
        return key.id

    async def _notify_secret_change(
        self,
        action: str,
        send: Callable[[APIKeyResponse, str, str], Awaitable[None]],
        key_id: int,
        target: Callable[[], str],
    ) -> None:
        # The hash is already committed and the caller can see the secret only in this response.
        try:
            await send(self.view(key_id), target(), self.username)
        except Exception:
            logger.warning("API key %s notification failed after commit", action)

    async def _modified(self, row):
        await self.db.commit()
        self.record(row)
        name = row.admin.username if row.admin else "Unknown"
        await modify_api_key(self.view(row.id), name, self.username)

    async def change(self, key_id: int, fields: dict) -> None:
        row = await records.update_api_key(self.db, self.rows[key_id], fields)
        await self._modified(row)

    async def rotate(self, key_id: int) -> None:
        secret, row = await records.revoke_api_key(self.db, self.rows[key_id])
        await self.db.commit()
        self.record(row)
        self._issued[key_id] = secret
        await self._notify_secret_change(
            "rotation", modify_api_key, key_id, lambda: row.admin.username if row.admin else "Unknown",
        )

    async def remove(self, ids: list[int]) -> None:
        notices = []
        for key_id in ids:
            row = self.rows[key_id]
            notices.append((self.view(key_id), row.admin.username if row.admin else "Unknown"))
            await records.delete_api_key(self.db, row)
        await self.db.commit()
        for view, name in notices:
            await remove_api_key(view, name, self.username)
