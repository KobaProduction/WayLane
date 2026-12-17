"""Decisions about which assigned Xray runtimes may receive one saved revision."""

from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime
from typing import Literal

MAX_ASSIGNMENTS = 256


@dataclass(frozen=True)
class AssignmentFence:
    node: str
    generation: int
    revision: int


@dataclass(frozen=True)
class AssignedRuntime:
    node: str
    generation: int
    status: str
    applied_generation: int | None
    action: str = ""


@dataclass(frozen=True)
class QueuedAssignment:
    generation: int
    action: Literal["restart", "reconfigure", "deploy"]
    updated_at: datetime


def runnable(runtimes: list[AssignedRuntime]) -> list[AssignedRuntime]:
    if len(runtimes) > MAX_ASSIGNMENTS:
        raise ValueError("Too many Nodes are assigned to the same saved Core profile")
    return [row for row in runtimes if row.status != "stopped" and row.action != "stop"]


def next_assignment(
    runtime: AssignedRuntime, *, restart_only: bool, live_update: bool, now: Callable[[], datetime],
) -> QueuedAssignment:
    live_reconfigure = live_update and runtime.status == "running" and int(runtime.applied_generation or 0) > 0
    return QueuedAssignment(
        generation=int(runtime.generation) + 1,
        action="restart" if restart_only else "reconfigure" if live_reconfigure else "deploy",
        updated_at=now(),
    )
