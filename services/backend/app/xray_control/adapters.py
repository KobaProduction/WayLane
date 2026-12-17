"""Use the existing Xray SQL state, document validation and secret hydration boundaries."""

from datetime import UTC, datetime

from pydantic import ValidationError
from sqlalchemy import insert, select, update

from app.db.base import begin_immediate_if_sqlite
from app.db.models import node_agent_registrations, node_agent_xray_desired
from app.node_subscription_desired import (
    ManagedSubscriptionError,
    managed_inbound_tags,
    validate_managed_inbound_baseline,
)
from app.operation.core_presets import CorePresetError
from app.routers.node_xray_resources import (
    agent_tls_material,
    editor_core_json,
    materialize_node_xray_config,
    node_facing_editor_core_json,
)
from app.xray_control.domain import AgentDesired, Current, InvalidConfiguration, Node, SavedProfile, StateConflict


class SQLControlState:
    def __init__(self, db):
        self.db = db

    async def begin(self):
        await begin_immediate_if_sqlite(self.db)

    async def node(self, node):
        fields = node_agent_registrations.c
        row = (await self.db.execute(select(fields.status, fields.capabilities).where(
            fields.node_uuid == node))).one_or_none()
        return Node(bool(row and row.status == "approved"), bool(row and
                    "xray.protobuf.binary" in (row.capabilities or [])))

    async def current(self, node, *, row_lock):
        fields = node_agent_xray_desired.c
        query = select(fields.generation, fields.runtime_status, fields.image_version, fields.config, fields.region,
                       fields.source_core_id).where(fields.node_uuid == node)
        if row_lock:
            query = query.with_for_update()
        row = (await self.db.execute(query)).one_or_none()
        return Current(int(row.generation), row.runtime_status, row.image_version, row.config,
                       row.region, row.source_core_id) if row is not None else None

    async def public_status(self, node):
        fields = node_agent_xray_desired.c
        query = select(fields.generation, fields.action, fields.image_version, fields.region, fields.source_core_id,
                       fields.applied_generation, fields.runtime_status, fields.last_error, fields.reported_at).where(
            fields.node_uuid == node)
        row = (await self.db.execute(query)).mappings().one_or_none()
        return dict(row) if row is not None else None

    async def write_and_commit(self, node, queued, *, exists):
        table = node_agent_xray_desired
        query = update(table).where(table.c.node_uuid == node) if exists else insert(table).values(node_uuid=node)
        await self.db.execute(query.values(
            generation=queued.generation, action=queued.action, image_version=queued.image, config=queued.config,
            region=queued.region, source_core_id=queued.source, runtime_status="pending", last_error=None,
            updated_at=datetime.now(UTC),
        ))
        await self.db.commit()


class SQLProfileGuard:
    def __init__(self, db, validate_deploy):
        self.db, self.validate_deploy = db, validate_deploy

    async def raw(self, node, config):
        tags = await managed_inbound_tags(self.db, node)
        try:
            validate_managed_inbound_baseline(config, tags)
        except ManagedSubscriptionError as exc:
            raise StateConflict(str(exc)) from exc

    async def saved(self, request):
        try:
            core, public = await editor_core_json(self.db, request.core)
            validate_managed_inbound_baseline(public, await managed_inbound_tags(self.db, request.node))
            image = self.validate_deploy(request.image, public)
            # Validate the protected template, then discard the hydrated private projection.
            await node_facing_editor_core_json(self.db, core.id, public)
        except ValidationError as exc:
            raise InvalidConfiguration("Saved Xray Core Editor profile failed validation") from exc
        except (ValueError, CorePresetError) as exc:
            raise InvalidConfiguration(str(exc)) from exc
        return SavedProfile(core.id, core.name, public, image)


class SQLAgentExchange:
    """Direct helper SQL. Never used by the binary session or the public admin query."""

    def __init__(self, db):
        self.db = db

    async def desired(self, node):
        fields = node_agent_xray_desired.c
        query = select(fields.generation, fields.applied_generation, fields.action, fields.image_version,
                       fields.region, fields.source_core_id, fields.config).where(fields.node_uuid == node)
        row = (await self.db.execute(query)).one_or_none()
        return AgentDesired(*row) if row is not None else None

    async def compose_config(self, node, desired):
        return await materialize_node_xray_config(self.db, node, {
            "config": desired.saved_config, "source_core_id": desired.source_core,
        })

    async def certificates(self, node):
        return await agent_tls_material(self.db, node)

    async def lock(self):
        await begin_immediate_if_sqlite(self.db)

    async def previous_report(self, node):
        fields = node_agent_xray_desired.c
        row = (await self.db.execute(select(fields.generation, fields.applied_generation).where(
            fields.node_uuid == node,
        ))).one_or_none()
        return (row.generation, row.applied_generation) if row is not None else None

    async def record_and_commit(self, report, applied, error):
        table = node_agent_xray_desired
        await self.db.execute(update(table).where(table.c.node_uuid == report.node).values(
            applied_generation=applied, runtime_status=report.status, last_error=error, reported_at=datetime.now(UTC),
        ))
        await self.db.commit()
