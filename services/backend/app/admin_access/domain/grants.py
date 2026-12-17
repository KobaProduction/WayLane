"""Framework-independent administrator authorization and delegated-key ceilings."""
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


def require_grant_ceiling(requested_permissions: dict, ceiling: dict, *, owner: bool) -> None:
    for resource_name, resource_perms in requested_permissions.items():
        for action, value in resource_perms.items():
            if isinstance(value, dict) and (set(value) != {"scope"} or value["scope"] not in PermissionScope):
                raise ValueError(f"Invalid scope for '{resource_name}.{action}'")

    if owner:
        return


    for resource_name, resource_perms in requested_permissions.items():
        if resource_perms is None:
            continue
        admin_resource = ceiling.get(resource_name)
        if admin_resource is None:
            raise ValueError(f"You don't have access to resource '{resource_name}'")

        for action, value in resource_perms.items():
            if value is None:
                continue
            admin_action = admin_resource.get(action) if admin_resource else None
            if admin_action is None:
                raise ValueError(f"You don't have the '{action}' permission on '{resource_name}'")
            if isinstance(value, dict) and admin_action is False:
                raise ValueError(f"You don't have the '{action}' permission on '{resource_name}'")
            # True means unrestricted — cannot grant if admin only has scoped access
            if value is True and admin_action is not True:
                raise ValueError(
                    f"Cannot grant '{resource_name}.{action}=True': "
                    f"your own access is scoped (scope={admin_action.get('scope', 0) if isinstance(admin_action, dict) else admin_action})"
                )
            # If both sides have a scope dict, key scope must not exceed admin scope
            if isinstance(value, dict) and isinstance(admin_action, dict):
                key_scope = value.get("scope", 0)
                admin_scope = admin_action.get("scope", 0)
                if key_scope > admin_scope:
                    raise ValueError(
                        f"Cannot grant '{resource_name}.{action}' with scope={key_scope}: your scope is {admin_scope}"
                    )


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
