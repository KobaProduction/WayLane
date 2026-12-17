"""Apply a single account change without duplicating Core policy delivery."""

from typing import Protocol

type NodeSignature = tuple[str, bytes, tuple[str, ...]]


class ModifyAccountPort[View](Protocol):
    def require_authority(self, *, core_policy: bool) -> None: ...
    async def require_manual_access(self) -> None: ...
    async def signature(self) -> NodeSignature: ...
    async def prepare(self, *, skip_role_limits: bool) -> None: ...
    def status(self) -> str: ...
    async def write(self) -> None: ...
    async def commit(self, *, redistribute: bool, core_policy: bool) -> None: ...
    async def project(self, *, redistribute: bool) -> View: ...
    def notify(self, view: View, *, old_status: str) -> None: ...


async def apply_prepared[View](
    port: ModifyAccountPort[View], *, before: NodeSignature | None, core_policy: bool,
) -> View:
    port.require_authority(core_policy=core_policy)
    old_status = port.status()
    before = await port.signature() if before is None else before
    await port.write()
    redistribute = not core_policy and await port.signature() != before
    await port.commit(redistribute=redistribute, core_policy=core_policy)
    view = await port.project(redistribute=redistribute)
    port.notify(view, old_status=old_status)
    return view


async def modify_account[View](
    port: ModifyAccountPort[View], *, skip_role_limits: bool, core_policy: bool,
) -> View:
    port.require_authority(core_policy=core_policy)
    if not skip_role_limits:
        await port.require_manual_access()
    before = await port.signature()
    await port.prepare(skip_role_limits=skip_role_limits)
    return await apply_prepared(port, before=before, core_policy=core_policy)
