"""Administrator directory and batch use cases; concrete SQL stays outside."""
from collections.abc import Awaitable, Callable

from app.admin_access.domain.account_queries import AccountSummary, UsageRange, enabled_changes, verify_selection
from app.admin_access.domain.accounts import AccountActor, AccountDenied, CoreOwnedSubscriptions, require_removable
from app.admin_access.ports import AccountBatch, AccountDirectory, AccountUsageReset, ManagedSubscriptions


async def directory_page[View](port: AccountDirectory[View, object], query: dict, actor: AccountActor):
    return await port.list(query, include_owner=actor.owner)


async def directory_simple(port: AccountDirectory, query: dict, actor: AccountActor):
    return await port.simple(query, include_owner=actor.owner)


async def read_usage[Usage](
    port: AccountDirectory[object, Usage], target_id: int, *, is_self: bool, query: UsageRange
) -> Usage:
    if is_self:
        query = query.own_account_only()
    elif not port.may_read_others():
        raise AccountDenied("You're not allowed")
    return await port.usage(target_id, query)


async def selection(port: AccountBatch, ids: list[int], actor: AccountActor) -> list[AccountSummary]:
    if not ids:
        return []
    rows = await port.select(ids)
    verify_selection(ids, rows, actor)
    return rows


async def require_not_provider_owned(port: AccountBatch, rows: list[AccountSummary]) -> None:
    if await port.has_provider_subscriptions([row.id for row in rows]):
        raise CoreOwnedSubscriptions("Core-managed subscription lifecycle must be changed through VPN Core")


async def delete_selected(port: AccountBatch, ids: list[int], actor: AccountActor) -> list[str]:
    rows = await selection(port, ids, actor)
    for row in rows:
        require_removable(row.identity)
    await require_not_provider_owned(port, rows)
    await port.delete([row.id for row in rows])
    usernames = [row.username for row in rows]
    for username in usernames:
        port.notify_removed(username)
    return usernames


async def set_enabled(
    port: AccountBatch, ids: list[int], actor: AccountActor, username: str, *, is_disabled: bool
) -> list[str]:
    rows = await selection(port, ids, actor)
    changed = enabled_changes(rows, username, is_disabled=is_disabled)
    before = {account_id: await port.are_sync_blocked(account_id) for account_id in changed}
    await port.update_status(changed, is_disabled=is_disabled)
    for account_id in changed:
        await port.reconcile(account_id, before[account_id])
        port.notify_status(account_id, is_disabled=is_disabled)
    return [row.username for row in rows if row.id in before]


async def reset_selected(port: AccountBatch, ids: list[int], actor: AccountActor) -> list[str]:
    rows = await selection(port, ids, actor)
    for row in rows:
        was_blocked = await port.are_sync_blocked(row.id)
        await port.reset_usage(row.id)
        await port.reconcile(row.id, was_blocked)
        port.notify_reset(row.id)
    return [row.username for row in rows]


async def run_subscription_action(
    port: AccountBatch, ids: list[int], actor: AccountActor, action: Callable[[int], Awaitable[None]]
) -> list[str]:
    rows = await selection(port, ids, actor)
    # This preflight must examine the whole selection before any write.
    await require_not_provider_owned(port, rows)
    for row in rows:
        await action(row.id)
    return [row.username for row in rows]


async def reset_usage[View](port: AccountUsageReset[View]) -> View:
    old_status = port.usage_status()
    await port.reset()
    if old_status == "limited" and port.usage_status() == "active":
        await port.reconcile_unlimited()
    return port.notify()


async def require_subscription_control(port: ManagedSubscriptions) -> None:
    if await port.has_provider_subscriptions():
        raise CoreOwnedSubscriptions("Core-managed subscription lifecycle must be changed through VPN Core")


async def toggle_admin_subscriptions(port: ManagedSubscriptions, *, activate: bool) -> None:
    await require_subscription_control(port)
    await port.set_status(activate=activate)
    await port.sync_status()
    port.log_status(activate=activate)


async def remove_admin_subscriptions(port: ManagedSubscriptions) -> int:
    await require_subscription_control(port)
    count = await port.select_removal()
    if count:
        await port.remove()
        await port.sync_removed()
        port.notify_removed()
    return count
