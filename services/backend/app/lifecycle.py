"""Lifecycle plans owned by one ASGI application."""

import inspect
from collections.abc import Callable
from contextlib import asynccontextmanager, contextmanager
from enum import IntEnum
from threading import Lock

type Hook = Callable[..., object]

# Standalone compatibility declarations. The production app builds its own plan.
startup_functions: list[Hook] = []
shutdown_functions: list[Hook] = []

# The legacy scheduler, NATS and runtime managers are process-owned. Multiple
# apps can be constructed and run sequentially; overlapping lifespans cannot
# safely start and tear down the same services.
_active_runtime = Lock()


def on_startup(func):
    if func not in startup_functions:
        startup_functions.append(func)
    return func


def on_shutdown(func):
    if func not in shutdown_functions:
        shutdown_functions.append(func)
    return func


async def _invoke(func, app, *, lifespan_ready: bool | None = None):
    if not callable(func):
        return
    try:
        parameters = inspect.signature(func).parameters
    except (TypeError, ValueError):
        parameters = {}
    arguments = {}
    if "app" in parameters:
        arguments["app"] = app
    if lifespan_ready is not None and "lifespan_ready" in parameters:
        arguments["lifespan_ready"] = lifespan_ready
    result = func(**arguments)
    if inspect.isawaitable(result):
        await result


@contextmanager
def _own_runtime(exclusive: bool):
    if exclusive and not _active_runtime.acquire(blocking=False):
        raise RuntimeError("Only one WayLane runtime lifespan may be active per process")
    try:
        yield
    finally:
        if exclusive:
            _active_runtime.release()


class CleanupPhase(IntEnum):
    QUIESCE = 0
    DEFAULT = 1
    TELEMETRY = 2


class Lifecycle:
    """Order explicit resource pairs and safely release attempted starts."""

    def __init__(self, *, process_exclusive: bool = False):
        self._startup: list[Hook] = []
        self._shutdown: list[tuple[Hook, Hook | None, CleanupPhase]] = []
        self._process_exclusive = process_exclusive

    def on_startup(self, callback: Hook) -> Hook:
        if callback not in self._startup:
            self._startup.append(callback)
        return callback

    def on_shutdown(
        self, callback: Hook, *, requires: Hook | None = None, phase: CleanupPhase = CleanupPhase.DEFAULT,
    ) -> Hook:
        hook = (callback, requires, phase)
        if hook not in self._shutdown:
            self._shutdown.append(hook)
        return callback

    def resource(self, start: Hook, stop: Hook, *, phase: CleanupPhase = CleanupPhase.DEFAULT) -> None:
        self.on_startup(start)
        self.on_shutdown(stop, requires=start, phase=phase)

    async def _finish(self, app, attempted: list[Hook], *, ready: bool) -> list[BaseException]:
        failures = []
        for callback, requires, _ in sorted(self._shutdown, key=lambda hook: hook[2]):
            if (requires is None and not ready) or (requires is not None and requires not in attempted):
                continue
            try:
                await _invoke(callback, app, lifespan_ready=ready)
            except BaseException as error:
                failures.append(error)
        return failures

    @asynccontextmanager
    async def lifespan(self, app):
        with _own_runtime(self._process_exclusive):
            attempted = []
            ready = False
            failure = None
            try:
                for callback in self._startup:
                    # Even a failed start may already have acquired a resource.
                    attempted.append(callback)
                    await _invoke(callback, app)
                ready = True
                yield
            except BaseException as error:
                failure = error
                raise
            finally:
                errors = await self._finish(app, attempted, ready=ready)
                if errors:
                    raise BaseExceptionGroup("WayLane lifecycle failed", ([failure] if failure is not None else []) + errors) from None


@asynccontextmanager
async def lifespan(app):
    """Keep the original standalone hook API without sharing app plans."""
    plan = Lifecycle()
    for callback in startup_functions:
        plan.on_startup(callback)
    for callback in shutdown_functions:
        plan.on_shutdown(callback)
    async with plan.lifespan(app):
        yield
