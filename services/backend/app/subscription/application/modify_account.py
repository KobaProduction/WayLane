"""Apply a single account change without duplicating Core policy delivery."""

from collections.abc import Awaitable, Callable
from typing import Protocol

from app.subscription.domain.device import DeviceBounds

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

async def prepare_patch[Groups](
    *, resolve_device_bounds: Callable[[], Awaitable[tuple[bool, int | None, DeviceBounds | None]]],
    require_device_capacity: Callable[[int], Awaitable[None]],
    enforce_role_limits: Callable[[int | None], Awaitable[None]],
    check_device_bounds: Callable[[DeviceBounds], Awaitable[None]],
    validate_groups: Callable[[], Awaitable[Groups]],
    validate_plan: Callable[[], Awaitable[None]],
    prepare_proxy: Callable[[Groups], Awaitable[None]],
    skip_role_limits: bool,
) -> Groups:
    changed, limit, bounds = await resolve_device_bounds()
    if changed and limit is not None and limit > 0:
        await require_device_capacity(limit)
    if not skip_role_limits:
        await enforce_role_limits(limit)
    if bounds is not None:
        await check_device_bounds(bounds)
    groups = await validate_groups()
    await validate_plan()
    await prepare_proxy(groups)
    return groups
