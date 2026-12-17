"""Framework-independent administrator authorization and delegated-key ceilings."""
from collections.abc import Callable, Iterable
from enum import IntEnum


class PermissionScope(IntEnum):
    """Scope for user-resource permissions. Stored as int in JSON for efficiency."""

    NONE = 0  # explicitly denied
    OWN = 1  # only own users (user.admin_id == admin.id)
    ALL = 2  # all users regardless of owner


class PermissionDenied(Exception):
    def __init__(self, detail: str = "Permission denied"):
        self.detail = detail
        super().__init__(detail)


def resolve_scope(action_perm) -> PermissionScope | None:
    """Return PermissionScope if the action value is a scoped permission, else None."""
    if isinstance(action_perm, dict):
        raw = action_perm.get("scope")
        if raw is not None:
            return PermissionScope(raw)
    return None


def _permission_level(value) -> PermissionScope:
    """Map an action to its access level, denying missing or malformed grants."""
    if value is True:
        return PermissionScope.ALL
    if isinstance(value, dict) and set(value) == {"scope"}:
        try:
            return PermissionScope(value["scope"])
        except (ValueError, TypeError):
            pass
    return PermissionScope.NONE


def intersect_grants(requested: dict, ceiling: dict) -> dict:
    """Keep only grants permitted by both maps, choosing the narrower action scope."""
    effective = {}
    for resource, actions in requested.items():
        allowed_actions = ceiling.get(resource)
        if allowed_actions is None:
            continue
        effective[resource] = {}
        for action, value in actions.items():
            allowed = allowed_actions.get(action)
            scope = min(_permission_level(value), _permission_level(allowed))
            if scope == PermissionScope.NONE:
                grant = False
            elif value is True and allowed is True:
                grant = True
            else:
                grant = {"scope": scope}
            effective[resource][action] = grant
    return effective


def _verify_scope_shapes(requested_permissions: dict) -> None:
    for resource, actions in requested_permissions.items():
        for action, value in actions.items():
            if isinstance(value, dict) and (set(value) != {"scope"} or value["scope"] not in PermissionScope):
                raise ValueError(f"Invalid scope for '{resource}.{action}'")


def _require_action_ceiling(resource: str, action: str, requested, ceiling) -> None:
    if ceiling is None or (isinstance(requested, dict) and ceiling is False):
        raise ValueError(f"You don't have the '{action}' permission on '{resource}'")
    if requested is True and ceiling is not True:
        scope = ceiling.get("scope", 0) if isinstance(ceiling, dict) else ceiling
        raise ValueError(f"Cannot grant '{resource}.{action}=True': your own access is scoped (scope={scope})")
    if isinstance(requested, dict) and isinstance(ceiling, dict):
        key_scope, admin_scope = requested.get("scope", 0), ceiling.get("scope", 0)
        if key_scope > admin_scope:
            raise ValueError(f"Cannot grant '{resource}.{action}' with scope={key_scope}: your scope is {admin_scope}")


def require_grant_ceiling(requested_permissions: dict, ceiling: dict, *, owner: bool) -> None:
    _verify_scope_shapes(requested_permissions)
    if owner:
        return
    for resource, actions in requested_permissions.items():
        if actions is None:
            continue
        granted = ceiling.get(resource)
        if granted is None:
            raise ValueError(f"You don't have access to resource '{resource}'")
        for action, value in actions.items():
            if value is not None:
                _require_action_ceiling(resource, action, value, granted.get(action) if granted else None)


_READ_ACTIONS = frozenset({"read", "read_simple", "read_general", "logs", "stats"})


def require_action(resource: str, action: str, value, *, limited: bool, disabled_when_limited: bool) -> None:
    if limited:
        if disabled_when_limited:
            raise PermissionDenied("Admin is limited — all access blocked")
        if action not in _READ_ACTIONS:
            raise PermissionDenied("Admin is limited — write actions blocked")
    if not value or resolve_scope(value) is PermissionScope.NONE:
        raise PermissionDenied(f"Permission denied: {resource}.{action}")


def require_scope(resource: str, action: str, value, *, actor_id: int | None, target_id: int | None) -> None:
    if resolve_scope(value) is PermissionScope.OWN and target_id != actor_id:
        raise PermissionDenied(f"Permission denied: {resource}.{action} (scope: own)")


def global_scope(value) -> bool:
    scope = resolve_scope(value)
    return value is True if scope is None else scope is PermissionScope.ALL

def resolve_action(permissions, resource: str, action: str):
    resource_permissions = permissions.get(resource) if permissions else None
    return (resource_permissions or {}).get(action) if resource_permissions is not None else None


def owner_scope_id(
    *, owner: bool, has_role: Callable[[], bool], read_action: Callable[[], object], read_actor: Callable[[], int | None],
) -> int | None:
    if not owner and has_role() and resolve_scope(read_action()) is PermissionScope.OWN:
        return read_actor()
    return None


def allowed_resource_ids(read_configured: Callable[[], list[int] | None], *, owner: bool) -> list[int] | None:
    return None if owner else read_configured()


def restrict_resource_ids(requested: list[int] | None, allowed: list[int] | None) -> list[int] | None:
    if allowed is None:
        return requested
    if requested is None:
        return allowed
    allowed_ids = set(allowed)
    return [resource_id for resource_id in requested if resource_id in allowed_ids]


def non_null_limit_overrides(fields: Iterable[str], read: Callable[[str], object]) -> dict[str, object]:
    return {field: value for field in fields if (value := read(field)) is not None}
