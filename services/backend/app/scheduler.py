"""Public scheduler module; defer the concrete scheduler until it is requested."""

from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from app._scheduler_instance import scheduler

__all__ = ["scheduler"]


def __getattr__(name: str):
    if name == "scheduler":
        from app._scheduler_instance import scheduler

        return scheduler
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
