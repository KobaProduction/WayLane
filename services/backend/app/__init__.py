"""Public backend API. Importing a domain must not load server or database drivers."""

from app import scheduler
from app.lifecycle import lifespan, on_shutdown, on_startup
from app.version import __version__

# Python binds a loaded submodule to its parent. The historical public
# app.scheduler attribute is the singleton, not the module. Preload only its
# stdlib-only facade, then resolve the public value lazily in either import order.
_scheduler_module = scheduler
del scheduler

__all__ = ["__version__", "create_app", "lifespan", "on_shutdown", "on_startup", "scheduler"]


def __getattr__(name: str):
    if name == "create_app":
        from app.app_factory import create_app

        return create_app
    if name == "scheduler":
        return _scheduler_module.scheduler
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
