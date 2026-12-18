"""Order individual administrator reconciliation and passive-account limits."""
from app.admin_access.ports import AdminLimitSweep, AdminMembers


async def reconcile_admin(port: AdminMembers, *, was_blocked: bool) -> int:
    blocked = await port.blocked()
    if was_blocked == blocked:
        return 0
    members = await port.members(blocked=blocked)
    await members.dispatch(blocked=blocked, wait=False)
    return members.size


async def limit_exceeded(port: AdminLimitSweep) -> int:
    targets = await port.exceeded()
    for admin_id in targets:
        await port.limit(admin_id)
        port.log_limited(admin_id)
        count = await port.disconnect(admin_id)
        if count:
            port.log_disconnected(admin_id, count)
    return len(targets)
