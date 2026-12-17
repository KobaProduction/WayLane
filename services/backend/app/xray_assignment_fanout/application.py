"""Queue an explicit Xray dispatch without starting stopped Nodes."""

from collections.abc import Callable
from datetime import datetime
from uuid import UUID

from .domain import AssignedRuntime, AssignmentFence, next_assignment, runnable
from .ports import AssignedXrayStore


async def _check_target(
    store: AssignedXrayStore, runtimes: list[AssignedRuntime], target: AssignmentFence,
) -> list[AssignedRuntime]:
    exact = [row for row in runtimes if row.node == target.node]
    if (len(exact) != 1 or exact[0].generation != target.generation
            or not await store.target_available(target.node)
            or await store.lock_revision() != target.revision):
        raise ValueError("The assigned server or saved configuration has changed")
    return exact


async def queue_assigned_xray(
    store: AssignedXrayStore,
    now: Callable[[], datetime],
    *,
    restart_only: bool,
    live_update: bool,
    target: AssignmentFence | None,
    receipt_id: UUID | None,
) -> int:
    runtimes = await store.lock_assignments(target.node if target is not None else None)
    if target is not None:
        runtimes = await _check_target(store, runtimes, target)
    applicable = runnable(runtimes)
    if not applicable:
        return 0
    public_config = None if restart_only else await store.validated_public_config()
    for runtime in applicable:
        next_state = next_assignment(runtime, restart_only=restart_only, live_update=live_update, now=now)
        if not await store.queue(runtime, next_state, public_config=public_config, write_config=not restart_only):
            await store.rollback()
            raise ValueError("Node generation changed while saving the Core profile")
        if target is not None and receipt_id is not None:
            await store.record_receipt(runtime.node, next_state.generation, receipt_id)
    await store.commit()
    return len(applicable)
