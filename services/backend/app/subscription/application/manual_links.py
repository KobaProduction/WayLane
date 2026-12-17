"""Authorize manual links before rendering or revealing an application import URL."""

from collections.abc import Awaitable, Callable


async def authorize_manual_links(
    may_copy: Callable[[], Awaitable[bool]], admit: Callable[[], Awaitable[None]],
) -> bool:
    if not await may_copy():
        return False
    await admit()
    return True


async def manual_links(
    admitted: bool, render: Callable[[], Awaitable[tuple[str | bytes, str]]],
) -> list[str] | list[bytes]:
    if not admitted:
        return []
    rendered, _ = await render()
    return rendered.splitlines()
