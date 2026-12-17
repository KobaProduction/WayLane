"""Revision-fenced draft inputs and results. No node address or runtime command lives here."""

from dataclasses import dataclass


class DraftConflict(ValueError):
    """The saved document no longer matches the revision being edited."""


@dataclass(frozen=True)
class Draft:
    config_id: str
    revision: int
    name: str | None = None
    inbound_changes: list[dict] | None = None
    egress_changes: list[dict] | None = None
    anti_dpi_changes: list[dict] | None = None
    preset_binding_changes: list[dict] | None = None
    routing_links: list[dict] | None = None
    group_policies: list[dict] | None = None
    dns_changes: list[dict] | None = None
    rule_changes: list[dict] | None = None
    entry_changes: list[dict] | None = None
    protected_document: dict | None = None

    @property
    def creating(self):
        return self.config_id == "new"

    @property
    def renames_objects(self):
        return any(change["operation"] == "rename_object" for change in self.entry_changes or [])


def check_revision(row, draft: Draft, verb: str):
    if row is None or row["revision"] != draft.revision:
        raise DraftConflict(f"Saved configuration changed; reload editor before {verb}")


def rename_result(row, name, revision):
    return {"id": row["id"], "name": name, "revision": revision + 1, "native_summary": row["native_summary"]}


def unchanged(row, revision):
    return {"id": row["id"], "name": row["name"], "revision": revision, "unchanged": True}
