"""Order current principal and role reconciliation, including passive-account limits."""
from collections.abc import Sequence

from app.admin_access.domain.disconnect import DisconnectRules
from app.admin_access.ports import AdminLimitSweep, AdminMembers, RoleMembers


async def reconcile_admin(port: AdminMembers, *, was_blocked: bool) -> int:
    blocked = await port.blocked()
    if was_blocked == blocked:
        return 0
    members = await port.members(blocked=blocked)
    await members.dispatch(blocked=blocked, wait=False)
    return members.size


async def _reconcile_role_batch(port: RoleMembers, statuses: list[str], *, blocked: bool, batch_size: int) -> int:
    if not statuses:
        return 0
    cursor = None
    total = 0
    while page := await port.page(statuses, cursor, batch_size):
        if not page.size:
            break
        cursor = page.last_uuid
        await page.dispatch(blocked=blocked, wait=True)
        total += page.size
        del page
    return total


async def reconcile_role(port: RoleMembers, rules: DisconnectRules, statuses: Sequence[str], *, batch_size: int) -> int:
    blocked, allowed = rules.buckets(statuses)
    removed = await _reconcile_role_batch(port, blocked, blocked=True, batch_size=batch_size)
    restored = await _reconcile_role_batch(port, allowed, blocked=False, batch_size=batch_size)
    return removed + restored


async def limit_exceeded(port: AdminLimitSweep) -> int:
    targets = await port.exceeded()
    for admin_id in targets:
        await port.limit(admin_id)
        port.log_limited(admin_id)
        count = await port.disconnect(admin_id)
        if count:
            port.log_disconnected(admin_id, count)
    return len(targets)
