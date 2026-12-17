"""Credential-store adapters; raw input and digest material stay outside use cases."""
from collections.abc import Awaitable, Callable, Mapping
from uuid import UUID

from app.db import AsyncSession
from app.db.crud.admin import build_admin_details, get_admin
from app.db.models import Admin, APIKey
from app.models.admin import AdminDetails, AdminRoleData, AdminStatus, AdminValidationResult, verify_password
from app.models.admin_role import RolePermissions
from app.operation.permissions import intersect_permissions


class SQLLoginAdmission:
    def __init__(
        self,
        db: AsyncSession,
        username: str,
        password: str,
        *,
        environment: Callable[[], Mapping[str, str]],
        debug: Callable[[], bool],
    ):
        self.db = db
        self.username = username
        self._password = password
        self._environment = environment
        self.debug = debug

    async def lookup(self) -> Admin | None:
        return await get_admin(self.db, self.username, load_users=False, load_usage_logs=False)

    async def password_matches(self, account: Admin) -> bool:
        return await verify_password(self._password, account.hashed_password)

    def project(self, account: Admin) -> AdminValidationResult:
        return AdminValidationResult(
            id=account.id, username=account.username, status=account.status, hashed_password=account.hashed_password
        )

    def matches_environment(self) -> bool:
        return self._environment().get(self.username) == self._password

    def environment_allowed(self) -> bool:
        return self.debug()

    def project_environment(self) -> AdminValidationResult:
        return AdminValidationResult(username=self.username, status=AdminStatus.active)


class SQLKeyAdmission:
    def __init__(
        self,
        db: AsyncSession,
        raw_key: str,
        *,
        prefix: str,
        key_lookup: Callable[[AsyncSession, str], Awaitable[APIKey | None]],
        metrics: Callable[[AsyncSession, int], Awaitable[tuple[int, int]]] | None,
    ):
        self.db = db
        self._raw_key = raw_key
        self.prefix = prefix
        self.key_lookup = key_lookup
        self.metrics = metrics

    def canonical_format(self) -> bool:
        if not self._raw_key or not self._raw_key.startswith(self.prefix):
            return False
        try:
            return UUID(self._raw_key[len(self.prefix) :]).version == 4
        except ValueError:
            return False

    async def lookup(self) -> APIKey | None:
        return await self.key_lookup(self.db, self._raw_key)

    def usable(self, key: APIKey) -> bool:
        return key.admin is not None and key.is_usable

    async def principal(self, key: APIKey) -> AdminDetails:
        admin = key.admin
        if self.metrics is not None:
            total, archived = await self.metrics(self.db, admin.id)
            return build_admin_details(admin, total_users=total, reseted_usage=archived)
        return build_admin_details(admin)

    def inherits_grants(self, key: APIKey) -> bool:
        return key.inherit_permissions

    def project_restricted_grants(self, key: APIKey, principal: AdminDetails) -> AdminDetails:
        permissions = RolePermissions.model_validate(key.permissions)
        if not principal.is_owner:
            permissions = intersect_permissions(
                permissions, principal.role.permissions if principal.role else RolePermissions()
            )
        role_data = dict(principal.role.model_dump() if principal.role else {})
        role_data["permissions"] = permissions.model_dump()
        role_data["is_owner"] = False
        principal.role = AdminRoleData.model_validate(role_data)
        principal._custom_api_key_id = key.id
        return principal
