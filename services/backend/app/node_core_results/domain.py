"""Transport-free generation and status rules for negotiated binary core reports."""

from dataclasses import dataclass, field
from typing import Literal

Core = Literal["xray", "blazecore"]


@dataclass(frozen=True, slots=True)
class VerifiedBlazeRelease:
    image: str
    version: str


@dataclass(frozen=True)
class CoreResult:
    node: str
    core: Core
    core_id: str
    generation: int
    status: str
    error: str = field(repr=False)
    operation: str = ""
    official_release: VerifiedBlazeRelease | None = None


@dataclass(frozen=True)
class Current:
    generation: int
    applied_generation: int
    action: str
    runtime_status: str | None = None
    official_release_required: bool = False
    official_release: VerifiedBlazeRelease | None = None
    separate_archive_result_required: bool = False
    timed_out: bool = False


@dataclass(frozen=True)
class Applied:
    generation: int
    last_error: str | None = field(repr=False)


def matches_xray_result(result: CoreResult, current: Current) -> bool:
    manual = result.operation == "sync_users"
    if manual != (current.action == "sync_users"):
        return False
    return not manual or (
        current.runtime_status == "pending" and result.status in {"running", "error", "requires_restart"}
    )


def _matches_official_blaze_result(result: CoreResult, current: Current) -> bool:
    if not current.official_release_required:
        return result.official_release is None
    if result.status == "running":
        return current.official_release is not None and result.official_release == current.official_release
    if result.status == "error":
        return current.runtime_status in {"pending", "error"}
    return True


def reconcile(result: CoreResult, current: Current | None) -> Applied | None:
    if current is None or current.generation != result.generation:
        return None
    if current.runtime_status == "disabled" or current.timed_out:
        return None
    if result.core == "xray" and not matches_xray_result(result, current):
        return None
    if result.core == "blazecore":
        if current.separate_archive_result_required or not _matches_official_blaze_result(result, current):
            return None
        expected = {"deploy": "running", "stop": "stopped"}.get(current.action)
        if result.status != "error" and result.status != expected:
            raise ValueError("BlazeCore result/action mismatch")
    applied = result.generation if result.status in ("running", "stopped") else current.applied_generation
    return Applied(applied, result.error[:240] if result.error else None)
