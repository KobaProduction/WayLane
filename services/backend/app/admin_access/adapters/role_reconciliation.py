"""Wire committed administrator policy changes to scoped node reconciliation."""

import asyncio
from collections.abc import Sequence

from app.admin_access.adapters.disconnect import SQLAdminLimitSweep, SQLAdminMembers, SQLRoleMembers, admin_rules
from app.admin_access.application.disconnect import limit_exceeded, reconcile_admin, reconcile_role
from app.admin_access.domain.disconnect import DisconnectRules
from app.db import AsyncSession, GetDB
from app.db.crud.admin_role import get_role
from app.db.models import Admin, AdminRole, AdminStatus
from app.observability.adapters.logging import get_logger
from app.subscription.adapters.delivery_runtime import (
    remove_subscriptions as sync_remove_subscriptions,
    sync_subscriptions,
)

logger = get_logger("admin-sync")

# Subscriptions per UUID-ordered page when a role policy change is applied to existing subscribers.
ROLE_SYNC_BATCH_SIZE = 500

_role_sync_locks: dict[int, asyncio.Lock] = {}
# Keeps background reconciliations referenced until they finish.
_role_sync_tasks: set[asyncio.Task] = set()


async def admin_users_sync_blocked(admin: Admin) -> bool:
    """Return whether the admin's current status and role policy block node access."""
    return (await admin_rules(admin)).blocks(admin.status)


async def sync_admin_users_for_block_transition(
    db: AsyncSession,
    admin: Admin,
    was_blocked: bool,
) -> int:
    """Dispatch user removals or restorations when an admin's block state changes."""
    port = SQLAdminMembers(db, admin, sync_remove_subscriptions, sync_subscriptions, admin_users_sync_blocked)
    return await reconcile_admin(port, was_blocked=was_blocked)


async def sync_role_users_for_block_transition(
    db: AsyncSession,
    role: AdminRole,
    statuses: Sequence[AdminStatus],
) -> int:
    """Apply the role's current policy for the given admin statuses in bounded user batches."""
    rules = DisconnectRules(role.disconnect_users_when_limited, role.disconnect_users_when_disabled)
    port = SQLRoleMembers(db, role.id, sync_remove_subscriptions, sync_subscriptions)
    return await reconcile_role(port, rules, statuses, batch_size=ROLE_SYNC_BATCH_SIZE)


async def apply_role_users_block_sync(role_id: int, statuses: Sequence[AdminStatus]) -> int:
    """Reconcile node users after a committed role policy change, outside the request.

    The role is read again under a per-role lock, so overlapping edits apply in order
    and the last one wins. Node delivery failures are logged by the node manager; an
    unreachable node receives a fresh snapshot when it reconnects.
    """
    lock = _role_sync_locks.setdefault(role_id, asyncio.Lock())
    try:
        async with lock, GetDB() as db:
            role = await get_role(db, role_id)
            if role is None:
                return 0
            synced_count = await sync_role_users_for_block_transition(db, role, statuses)
    except Exception:
        logger.exception("Failed to apply the disconnect policy of role %s to node users", role_id)
        return 0
    if synced_count:
        logger.info("Applied the disconnect policy of role %s to %s node users", role_id, synced_count)
    return synced_count


def schedule_role_users_block_sync(role_id: int, statuses: Sequence[AdminStatus]) -> asyncio.Task:
    """Start the node reconciliation for a committed role policy change in the background."""
    task = asyncio.create_task(apply_role_users_block_sync(role_id, list(statuses)))
    _role_sync_tasks.add(task)
    task.add_done_callback(_role_sync_tasks.discard)
    return task


async def limit_exceeded_admins(db: AsyncSession, logger=None) -> int:
    port = SQLAdminLimitSweep(db, logger, sync_admin_users_for_block_transition)
    return await limit_exceeded(port)


async def enforce_admin_limits_now(logger=None):
    """Flip active admins that exceeded data_limit without waiting for the scheduler tick."""
    async with GetDB() as db:
        await limit_exceeded_admins(db, logger=logger)
