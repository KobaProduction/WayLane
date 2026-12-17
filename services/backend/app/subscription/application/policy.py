"""Commit one policy revision before reconciling its node projection."""

from typing import Protocol

from app.subscription.domain.policy import PolicySnapshot, PolicyUpdate, plan_policy, requested_enabled


class PolicyPort[View](Protocol):
    async def lock_and_read(self) -> PolicySnapshot: ...
    async def commit_revision(self, request: PolicyUpdate, enabled: bool | None) -> None: ...
    async def refresh(self) -> None: ...
    async def reconcile(self) -> None: ...
    async def project(self) -> View: ...


async def update_policy[View](port: PolicyPort[View], request: PolicyUpdate) -> View:
    current = await port.lock_and_read()
    if plan_policy(current, request):
        await port.commit_revision(request, requested_enabled(current, request))
        await port.refresh()
    await port.reconcile()
    return await port.project()
