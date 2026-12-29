"""Owner visibility shared by the subscription catalog and its traffic stream."""

from fastapi import HTTPException

from app.models.admin import AdminDetails
from app.operation.permissions import is_scope_all


def can_browse_owners(admin: AdminDetails) -> bool:
    return is_scope_all(admin, "subscriptions", "read") and is_scope_all(admin, "admins", "read")


def catalog_owner(admin: AdminDetails, owner_id: int | None) -> int | None:
    if owner_id is None or owner_id == admin.id:
        return owner_id
    if not can_browse_owners(admin):
        raise HTTPException(403, "Administrator subscription preview is outside the read scope")
    return owner_id
