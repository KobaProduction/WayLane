"""Authorize one operation under the existing Node/current locks, then enqueue exactly once."""

from collections.abc import Callable
from datetime import datetime

from .domain import (
    ACTIVE_STATUSES,
    MAX_OPERATION_AGE,
    Expiration,
    InvalidOperation,
    Pending,
    ReconnectCompletion,
    Report,
    Request,
    admits_report,
    approved_node,
    before_cutoff,
    expired,
    fresh,
    has_image_for_action,
    negotiated,
    next_generation,
)
from .ports import OperationReports, Operations, RuntimeLifecycle


class QueueOperation:
    def __init__(self, state: Operations, now: Callable[[], datetime], new_id: Callable[[], str],
                 repository_of: Callable[[str], str | None], official_repository: str):
        self.state, self.now, self.new_id = state, now, new_id
        self.repository_of, self.official_repository = repository_of, official_repository

    async def run(self, request: Request):
        has_image_for_action(request)
        node = approved_node(await self.state.lock_node(request.node))
        if request.action == "update" and request.image is not None:
            repository = self.repository_of(request.image)
            if repository != self.official_repository and not await self.state.has_repository(request.node, repository):
                raise InvalidOperation("This registry is not configured for the selected Node")
        negotiated(request, node)
        fresh(node, self.now)
        current = await self.state.lock_operation(request.node)
        abandoned = bool(current and current.status in ACTIVE_STATUSES and expired(current, self.now()))
        if abandoned:
            await self.state.expire(request.node, self.now())
        generation = next_generation(request, current, abandoned)
        now = self.now()
        pending = Pending(self.new_id(), generation, request.action, request.image, now)
        await self.state.write_and_commit(request.node, pending, exists=current is not None)
        return {"node_uuid": request.node, **pending.values()}


async def accept_report(state: OperationReports, report: Report) -> bool:
    if not admits_report(await state.lock_and_read(report.node), report):
        return False
    await state.write_and_commit(report)
    return True


async def expire_abandoned(state: RuntimeLifecycle, node: str, now: Callable[[], datetime]) -> bool:
    candidate = await state.expiry_candidate(node)
    if candidate is None or candidate.status not in ACTIVE_STATUSES:
        return False
    checked_at = now()
    cutoff = checked_at - MAX_OPERATION_AGE
    if not before_cutoff(candidate.created_at, cutoff):
        return False
    if not await state.expire_if_stale(node, Expiration(cutoff, checked_at)):
        return False
    await state.commit()
    return True


async def complete_authenticated_reconnect(
    state: RuntimeLifecycle, node: str, now: Callable[[], datetime],
) -> None:
    await state.finish_reconnect(node, ReconnectCompletion(now(), now()))
    await state.commit()
