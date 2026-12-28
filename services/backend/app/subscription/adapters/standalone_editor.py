"""Narrow SQL/read projection for a standalone subscription's operator editor."""

import re
from datetime import UTC, datetime

from sqlalchemy import func, select

from app.db import AsyncSession
from app.db.models import Group, Subscription
from app.models.admin import AdminDetails
from app.models.group import GroupSimple, GroupsSimpleResponse
from app.operation.permissions import PermissionDenied, apply_group_access, enforce_permission, is_scope_all
from app.subscription.application.group_selection import GroupSelectionHidden
from app.subscription.domain.entitlement import is_core_managed
from app.subscription.domain.standalone_editor import StandaloneSnapshot, standalone_edit_version


def _allows(admin: AdminDetails, resource: str, action: str) -> bool:
    try:
        enforce_permission(admin, resource, action)
        return True
    except PermissionDenied:
        return False


def can_browse_group_options(admin: AdminDetails) -> bool:
    subscription_write = any(_allows(admin, "subscriptions", action) for action in ("create", "update"))
    group_read = any(_allows(admin, "groups", action) for action in ("read_simple", "read"))
    return subscription_write and group_read


def can_filter_groups(admin: AdminDetails) -> bool:
    return _allows(admin, "subscriptions", "read") and any(
        _allows(admin, "groups", action) for action in ("read_simple", "read")
    )


def can_edit_standalone(admin: AdminDetails, row: Subscription) -> bool:
    if is_core_managed(row) or not _allows(admin, "subscriptions", "update"):
        return False
    return is_scope_all(admin, "subscriptions", "update") or row.admin_id == admin.id


def editable_current_groups(admin: AdminDetails, row: Subscription) -> list[GroupSimple]:
    if not can_browse_group_options(admin):
        return []
    allowed = apply_group_access(admin, row.group_ids)
    visible = set(row.group_ids if allowed is None else allowed)
    return [GroupSimple(id=group.id, name=group.name) for group in row.groups
            if group.id in visible and not group.is_disabled]


async def save_standalone_note(db: AsyncSession, row: Subscription, note: str | None) -> None:
    """Save metadata on the locked row without scheduling network changes."""
    row.note = (note or "").strip() or None
    row.edit_at = datetime.now(UTC)
    await db.commit()


def standalone_version(row: Subscription) -> str:
    return standalone_edit_version(StandaloneSnapshot(
        row.uuid, row.edit_at, tuple(row.group_ids), row.expire, row.data_limit, row.hwid_limit,
        row.status.value, row.entitlement_revision, row.policy_revision,
    ))


def _group_name_match(db: AsyncSession, term: str):
    if db.get_bind().dialect.name == "sqlite":
        return Group.name.regexp_match("(?i)" + re.escape(term))
    return Group.name.icontains(term, autoescape=True)


async def browse_group_options(
    db: AsyncSession, admin: AdminDetails, *, search: str, limit: int, offset: int, include_disabled: bool = False,
) -> GroupsSimpleResponse:
    stmt = select(Group.id, Group.name)
    if not include_disabled:
        stmt = stmt.where(Group.is_disabled.is_(False))
    allowed = apply_group_access(admin, None)
    if allowed is not None:
        stmt = stmt.where(Group.id.in_(allowed))
    term = search.strip()
    if term:
        stmt = stmt.where(_group_name_match(db, term))
    count = (await db.execute(select(func.count()).select_from(stmt.subquery()))).scalar_one()
    ordered = stmt.order_by(func.lower(Group.name), Group.id).offset(offset).limit(limit)
    rows = (await db.execute(ordered)).all()
    return GroupsSimpleResponse(groups=[GroupSimple(id=row.id, name=row.name) for row in rows], total=count)


async def active_group_additions(
    db: AsyncSession, admin: AdminDetails, requested: list[int], *, retained: list[int] | None = None,
) -> None:
    additions = sorted(set(requested) - set(retained or ()))
    if not additions:
        return
    allowed = apply_group_access(admin, additions)
    if allowed is not None and set(allowed) != set(additions):
        raise GroupSelectionHidden
    stmt = select(Group.id).where(Group.id.in_(additions), Group.is_disabled.is_(False))
    actual = (await db.execute(stmt.order_by(Group.id).with_for_update(of=Group, read=True))).scalars().all()
    if set(actual) != set(additions):
        raise GroupSelectionHidden
