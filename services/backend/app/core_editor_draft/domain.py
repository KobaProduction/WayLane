"""Revision-fenced draft inputs and results. No node address or runtime command lives here."""

from dataclasses import dataclass, field
from datetime import datetime
from typing import Literal, TypedDict


class DraftConflict(ValueError):
    """The saved document no longer matches the revision being edited."""


class DraftIntegrityConflict(ValueError):
    """The panel save could not reserve the document or one of its bindings."""


class DraftReceipt(TypedDict):
    id: str
    name: str
    revision: int


class DraftSaved(DraftReceipt):
    native_summary: dict


class DraftCreated(DraftSaved):
    created_at: datetime
    updated_at: datetime


class DraftUnchanged(DraftReceipt):
    unchanged: Literal[True]


type DraftWriteReceipt = DraftSaved | DraftCreated | DraftUnchanged


@dataclass(frozen=True)
class Draft:
    config_id: str
    revision: int
    name: str | None = None
    inbound_changes: list[dict] | None = field(default=None, repr=False)
    egress_changes: list[dict] | None = field(default=None, repr=False)
    anti_dpi_changes: list[dict] | None = field(default=None, repr=False)
    preset_binding_changes: list[dict] | None = field(default=None, repr=False)
    routing_links: list[dict] | None = field(default=None, repr=False)
    group_policies: list[dict] | None = field(default=None, repr=False)
    dns_changes: list[dict] | None = field(default=None, repr=False)
    rule_changes: list[dict] | None = field(default=None, repr=False)
    entry_changes: list[dict] | None = field(default=None, repr=False)
    protected_document: dict | None = field(default=None, repr=False)
    binding_count: int | None = None
    source_document: dict | None = field(default=None, repr=False)
    json_steps: tuple[Draft, ...] = field(default=(), repr=False)

    @property
    def creating(self):
        return self.config_id == "new"

    @property
    def renames_objects(self):
        return any(change["operation"] == "rename_object" for change in self.entry_changes or [])


@dataclass(frozen=True)
class DraftRevision[Snapshot]:
    id: str
    name: str
    revision: int
    native_summary: dict
    snapshot: Snapshot = field(repr=False)
    has_renamed_bindings: bool = False


def check_revision[Snapshot](
    document: DraftRevision[Snapshot] | None, draft: Draft, verb: str,
) -> DraftRevision[Snapshot]:
    if document is None or document.revision != draft.revision:
        raise DraftConflict(f"Saved configuration changed; reload editor before {verb}")
    return document


def rename_result(document: DraftRevision, name: str, revision: int) -> DraftSaved:
    return {"id": document.id, "name": name, "revision": revision + 1, "native_summary": document.native_summary}


def unchanged(document: DraftRevision, revision: int) -> DraftUnchanged:
    return {"id": document.id, "name": document.name, "revision": revision, "unchanged": True}
