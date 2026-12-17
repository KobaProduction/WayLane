"""Catalog use cases independent of HTTP, SQLAlchemy and encrypted storage."""

from .domain import DeleteOutcome, Metadata, NamePolicy, RecordChange, RecordConflict, RecordDetail, RecordNotFound
from .ports import CatalogAssignments, CatalogRecords

_MISSING = "Saved BlazeCore configuration was not found"
_STALE = "Saved configuration changed or was removed"


class SavedCatalog[Snapshot]:
    def __init__(self, records: CatalogRecords[Snapshot], name_policy: NamePolicy) -> None:
        self.records = records
        self.name_policy = name_policy

    async def list(self) -> list[Metadata]:
        return await self.records.list_metadata()

    async def detail(self, config_id: str) -> RecordDetail:
        result = await self.records.read_metadata(config_id)
        if result is None:
            raise RecordNotFound(_MISSING)
        return result

    async def rename(self, config_id: str, revision: int, name: str) -> RecordChange:
        normalized = self.name_policy(name)
        if not await self.records.rename(config_id, revision, normalized):
            raise RecordConflict(_STALE)
        return {"id": config_id, "name": normalized, "revision": revision + 1}

    async def copy(self, config_id: str, revision: int, name: str) -> Metadata:
        copied = await self.records.copy(config_id, revision, self.name_policy(name))
        if copied is None:
            raise RecordConflict(_STALE)
        return copied

    async def delete(self, config_id: str, revision: int) -> None:
        outcome = await self.records.remove_unassigned(config_id, revision)
        if outcome is DeleteOutcome.ASSIGNED:
            raise RecordConflict("Configuration is assigned to a Node; unassign it before deleting")
        if outcome is DeleteOutcome.CHANGED:
            raise RecordConflict(_STALE)

    async def capture(self, node_uuid: str, name: str) -> Metadata:
        normalized = self.name_policy(name)
        captured = await self.records.capture_candidate(node_uuid)
        if captured is None or not captured.is_capturable():
            raise RecordConflict("Node must have an applied native BlazeCore profile")
        # Transfer an opaque, already encrypted snapshot. Never decrypt it for capture.
        return await self.records.save_capture(normalized, captured.sealed)


async def inventory(assignments: CatalogAssignments, config_id: str) -> dict:
    document = await assignments.read_metadata(config_id)
    if document is None:
        raise RecordNotFound(_MISSING)
    items = await assignments.assigned_nodes(config_id, modern=document.modern)
    if not document.modern:
        return {"items": items, "count": len(items)}
    previous = await assignments.rollback_revisions(config_id)
    targets, blocked = await assignments.eligible_and_blocked()
    return {
        "items": [{**item, "rollback_revision": previous.get(item["node_uuid"])} for item in items],
        "count": len(items), "targets": targets, "blocked": blocked,
    }
