"""Transport-free generation and status rules for negotiated binary core reports."""

from dataclasses import dataclass, field
from typing import Literal

Core = Literal["xray", "awg", "blazecore"]


@dataclass(frozen=True)
class CoreResult:
    node: str
    core: Core
    core_id: str
    generation: int
    status: str
    error: str = field(repr=False)


@dataclass(frozen=True)
class Current:
    generation: int
    applied_generation: int
    action: str


@dataclass(frozen=True)
class Applied:
    generation: int
    last_error: str | None = field(repr=False)


def reconcile(result: CoreResult, current: Current | None) -> Applied | None:
    if current is None or current.generation != result.generation:
        return None
    if result.core == "blazecore" and result.status != "error":
        expected = {"deploy": "running", "stop": "stopped"}.get(current.action)
        if result.status != expected:
            raise ValueError("BlazeCore result/action mismatch")
    applied = result.generation if result.status in ("running", "stopped") else current.applied_generation
    return Applied(applied, result.error[:240] if result.error else None)
