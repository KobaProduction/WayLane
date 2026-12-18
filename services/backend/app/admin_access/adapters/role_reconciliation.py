"""Wire committed administrator policy changes to scoped node reconciliation."""

import asyncio

from app.admin_access.adapters.disconnect import SQLAdminLimitSweep, SQLAdminMembers, admin_rules
from app.admin_access.application.disconnect import limit_exceeded, reconcile_admin
from app.db import AsyncSession, GetDB
from app.db.models import Admin
from app.subscription.adapters.delivery_runtime import (
    remove_subscriptions as sync_remove_subscriptions,
    retry_deferred_subscription_reconcile,
    sync_subscriptions,
)

# Keeps background reconciliations referenced until they finish.
_pending_role_refresh_wakes: set[asyncio.Task] = set()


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


def wake_committed_role_refreshes() -> asyncio.Task:
    """Wake only the durable per-Node ledger after the role policy commits."""
    task = asyncio.create_task(retry_deferred_subscription_reconcile())
    _pending_role_refresh_wakes.add(task)
    task.add_done_callback(_pending_role_refresh_wakes.discard)
    return task


async def limit_exceeded_admins(db: AsyncSession, logger=None) -> int:
    port = SQLAdminLimitSweep(db, logger, sync_admin_users_for_block_transition)
    return await limit_exceeded(port)


async def enforce_admin_limits_now(logger=None):
    """Flip active admins that exceeded data_limit without waiting for the scheduler tick."""
    async with GetDB() as db:
        await limit_exceeded_admins(db, logger=logger)
