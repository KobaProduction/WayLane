"""Persist one authenticated binary result; never project or select native configuration."""

from datetime import UTC, datetime

from sqlalchemy import select, update

from app.blazecore_control.domain.official import decode_official_config, is_official_namespace
from app.db.base import begin_immediate_if_sqlite
from app.db.models import node_agent_blazecore_desired, node_agent_xray_desired
from app.db.xray_desired import compare_write
from app.node_core_results.domain import Current, VerifiedBlazeRelease
from app.node_event_history.adapters import append_node_event

TABLES = {"xray": node_agent_xray_desired, "blazecore": node_agent_blazecore_desired}


class SQLResultStore:
    def __init__(self, db):
        self.db = db

    async def lock(self):
        await begin_immediate_if_sqlite(self.db)

    async def current(self, result):
        if result.core == "blazecore":
            return await self._current_blaze(result.node)
        fields = TABLES[result.core].c
        query = select(fields.generation, fields.applied_generation, fields.action, fields.runtime_status,
                       fields.last_error).where(fields.node_uuid == result.node)
        row = (await self.db.execute(query)).one_or_none()
        return Current(*row[:4], timed_out=row.last_error == "switch_timeout") if row is not None else None

    async def _current_blaze(self, node: str) -> Current | None:
        fields = node_agent_blazecore_desired.c
        query = select(fields.generation, fields.applied_generation, fields.action, fields.runtime_status,
                       fields.image, fields.config, fields.last_error).where(fields.node_uuid == node).with_for_update()
        row = (await self.db.execute(query)).one_or_none()
        if row is None:
            return None
        official = is_official_namespace(row.image)
        # This is the secret-free lifecycle seed, never a saved native profile or management material.
        release = decode_official_config(row.config) if official else None
        identity = VerifiedBlazeRelease(row.image, release.version) if release is not None else None
        return Current(
            row.generation, row.applied_generation, row.action, row.runtime_status, official, identity,
            timed_out=row.last_error == "switch_timeout",
            separate_archive_result_required=row.action == "deploy" and row.image is None,
        )

    async def write(self, result, applied):
        values = {"applied_generation": applied.generation, "runtime_status": result.status,
                  "last_error": applied.last_error, "reported_at": datetime.now(UTC)}
        if result.core == "xray":
            if result.status not in {"running", "stopped"}:
                # A nonterminal report cannot roll back a same-generation success.
                values.pop("applied_generation")
            return await compare_write(self.db, result.node, result.generation, values, runtime_report=True,
                                       expected_runtime_status="pending" if result.operation == "sync_users" else None)
        table = TABLES[result.core]
        stmt = update(table).where(table.c.node_uuid == result.node, table.c.generation == result.generation)
        return (await self.db.execute(stmt.values(**values))).rowcount == 1

    async def fail_xray_preparation(self, node: str, generation: int, observed_status: str, *,
                                    manual_sync: bool = False) -> bool:
        error = ("Managed Xray subscription sync could not be prepared"
                 if manual_sync else "Saved Xray Core preset cannot be prepared; reapply after repair")
        return await compare_write(self.db, node, generation, {
            "runtime_status": "error",
            "last_error": error,
            "reported_at": datetime.now(UTC),
        }, expected_runtime_status=observed_status)

    async def rollback(self):
        await self.db.rollback()

    async def publish_event(self, result, operation):
        await append_node_event(self.db, result.node, kind=f"{result.core}_result", core_id=result.core_id,
                                generation=result.generation, status=result.status,
                                operation=operation, error_code=result.error)

    async def commit(self):
        await self.db.commit()
