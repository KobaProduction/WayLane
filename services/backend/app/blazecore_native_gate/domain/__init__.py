"""Revision, format and recovery conditions independent of protected document codecs."""

from dataclasses import dataclass, field
from typing import Any


class Conflict(RuntimeError):
    """The selected native profile cannot accept an edit."""


class InvalidDocument(ValueError):
    """Stable public error for failed private validation."""


@dataclass(frozen=True)
class Edit:
    node: str
    generation: int
    expected_revision: int
    entries: list[dict] = field(repr=False)
    publications: list[Any] = field(repr=False)
    source_config: str | None = None
    source_revision: int | None = None
    operation_id: str | None = None

    @property
    def checked(self):
        return bool(self.operation_id)


@dataclass(frozen=True)
class Current:
    revision: int
    last_error: str | None


@dataclass(frozen=True)
class Compiled:
    listener_names: list[str]
    native: str | None = field(repr=False)


@dataclass(frozen=True)
class Replacement:
    revision: int
    source_revision: int | None
    summary: dict | None
    native: str | None = field(repr=False)
    publications: str | None = field(repr=False)


def next_revision(edit: Edit, existing: Current | None, maximum: int) -> int:
    revision = existing.revision if existing else 0
    if revision != edit.expected_revision or revision >= maximum:
        raise Conflict("Reload the current BlazeCore profile revision")
    return revision + 1


def ready_for_edit(current: Current | None):
    if current and current.last_error in {"profile_uncertain", "profile_recovery_required"}:
        raise Conflict("Reconcile the current runtime before applying")


def native_summary(entries: list[dict], names: list[str]) -> dict | None:
    summary = {"listener_count": len(names), "names": names,
               "ports": [int(entry["address"].rsplit(":", 1)[-1])
                         for entry in entries if "name" in entry and "address" in entry]} if names else None
    groups = sorted(entry["client_group"] for entry in entries if "client_group" in entry)
    if groups:
        summary = (summary or {"listener_count": 0, "names": [], "ports": []}) | {"groups": groups}
    return summary
