from functools import partial, wraps

from app.admin_access.domain import grants
from app.admin_access.domain.grants import intersect_grants
from app.models.admin import AdminDetails
from app.models.admin_role import RoleLimits, RolePermissions

# Public exception used by HTTP and CLI adapters.
PermissionDenied = grants.PermissionDenied


class LimitExceeded(Exception):
    def __init__(self, detail: str):
        self.detail = detail
        super().__init__(detail)


def _get_resource_action(admin: AdminDetails, resource: str, action: str):
    """Return the action permission value for resource+action, or None if missing."""
    permissions = admin.role.permissions if admin.role else None
    return grants.resolve_action(permissions, resource, action)


def intersect_permissions(requested: RolePermissions, ceiling: RolePermissions) -> RolePermissions:
    """Preserve the transport models while intersecting grants in the domain."""
    grants = intersect_grants(requested.model_dump(exclude_none=True), ceiling.model_dump(exclude_none=True))
    return RolePermissions.model_validate(grants)


def enforce_permission(admin: AdminDetails, resource: str, action: str) -> None:
    if not admin.is_owner:
        grants.require_action(resource, action, _get_resource_action(admin, resource, action),
                              limited=admin.is_limited, disabled_when_limited=bool(admin.role and admin.role.disabled_when_limited))


def enforce_scope(admin: AdminDetails, resource: str, action: str, target_admin_id: int | None) -> None:
    if not admin.is_owner:
        grants.require_scope(resource, action, _get_resource_action(admin, resource, action),
                             actor_id=admin.id, target_id=target_admin_id)


def is_scope_all(admin: AdminDetails, resource: str, action: str) -> bool:
    return admin.is_owner or grants.global_scope(_get_resource_action(admin, resource, action))


def get_scope_admin_id(admin: AdminDetails, resource: str, action: str) -> int | None:
    return grants.owner_scope_id(
        owner=admin.is_owner, has_role=lambda: admin.role is not None, read_actor=lambda: admin.id,
        read_action=partial(_get_resource_action, admin, resource, action),
    )


def get_effective_limits(admin: AdminDetails) -> RoleLimits:
    """
    Merge role limits with per-admin permission_overrides.
    Non-null override values win over role limits.
    """
    base = admin.role.limits if admin.role else RoleLimits()
    overrides = admin.permission_overrides

    if overrides is None:
        return base

    updates = grants.non_null_limit_overrides(overrides.model_fields_set, partial(getattr, overrides))
    return base.model_copy(update=updates)


def get_allowed_group_ids(admin: AdminDetails) -> list[int] | None:
    """None means all groups allowed (owner or no restriction)."""
    return grants.allowed_resource_ids(lambda: admin.role.access.allowed_group_ids if admin.role else None, owner=admin.is_owner)


def get_allowed_template_ids(admin: AdminDetails) -> list[int] | None:
    """None means all templates are allowed (owner or no restriction)."""
    return grants.allowed_resource_ids(lambda: admin.role.access.allowed_template_ids if admin.role else None, owner=admin.is_owner)


def apply_group_access(admin: AdminDetails, ids: list[int] | None) -> list[int] | None:
    """Intersect requested ids with admin's allowed_group_ids."""
    return grants.restrict_resource_ids(ids, get_allowed_group_ids(admin))


def apply_template_access(admin: AdminDetails, ids: list[int] | None) -> list[int] | None:
    """Intersect requested ids with admin's allowed_template_ids."""
    return grants.restrict_resource_ids(ids, get_allowed_template_ids(admin))


def check_permission(resource: str, action: str):
    """
    Decorator for operation-layer methods.
    Signature: async def method(self, db, *args, admin: AdminDetails, **kwargs)
    """

    def decorator(func):
        @wraps(func)
        async def wrapper(self, db, *args, admin: AdminDetails, **kwargs):
            enforce_permission(admin, resource, action)
            return await func(self, db, *args, admin=admin, **kwargs)

        return wrapper

    return decorator
