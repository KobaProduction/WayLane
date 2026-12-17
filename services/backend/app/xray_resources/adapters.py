"""Local SQL/catalog adapters. Runtime delivery and secret hydration remain independent."""

from datetime import UTC, datetime

from sqlalchemy import delete, insert, select, update

from app.db.base import begin_immediate_if_sqlite
from app.db.models import (
    ProxyInbound,
    node_agent_registrations,
    node_agent_xray_desired,
    node_agent_xray_managed_inbounds,
)
from app.db.tls import agent_tls_bindings, tls_presets
from app.node_subscription_desired import ManagedSubscriptionError, _inbound_map, managed_inbound_tags
from app.routers.node_xray_resources import queue_xray_refresh, replace_routing, routing_from_editor, xray_tls_inbound
from app.routers.xray_inbound_users import replace_inbound_users
from app.xray_resources.domain import InvalidResource, Snapshot, TargetNode


class SQLResources:
    def __init__(self, db):
        self.db = db

    async def begin(self):
        await begin_immediate_if_sqlite(self.db)

    async def approved(self, node):
        fields = node_agent_registrations.c
        return await self.db.scalar(select(fields.status).where(fields.node_uuid == node)) == "approved"

    async def wss(self, node):
        fields = node_agent_registrations.c
        caps = await self.db.scalar(select(fields.capabilities).where(fields.node_uuid == node))
        return "xray.protobuf.binary" in (caps or [])

    async def current(self, node):
        fields = node_agent_xray_desired.c
        row = (await self.db.execute(select(fields.generation, fields.runtime_status, fields.config).where(
            fields.node_uuid == node))).one_or_none()
        return Snapshot(int(row.generation), row.runtime_status, row.config) if row is not None else None

    async def inbound_tags(self, node):
        return await managed_inbound_tags(self.db, node)

    async def inbound_registered(self, tag):
        return bool(await self.db.scalar(select(ProxyInbound.id).where(ProxyInbound.tag == tag)))

    async def add_inbound(self, node, tag):
        table = node_agent_xray_managed_inbounds
        await self.db.execute(insert(table).values(node_uuid=node, inbound_tag=tag, created_at=datetime.now(UTC)))

    async def remove_inbound(self, node, tag):
        table = node_agent_xray_managed_inbounds
        result = await self.db.execute(delete(table).where(table.c.node_uuid == node, table.c.inbound_tag == tag))
        return result.rowcount == 1

    async def queue(self, node, generation, config=None):
        table = node_agent_xray_desired
        options = {} if config is None else {"config": config}
        await self.db.execute(update(table).where(table.c.node_uuid == node).values(
            **options, generation=generation, action="reconfigure", runtime_status="pending",
            last_error=None, updated_at=datetime.now(UTC),
        ))

    async def commit(self):
        await self.db.commit()


class SQLDocuments:
    def __init__(self, db):
        self.db = db

    def inbound(self, config, tag):
        try:
            return _inbound_map(config).get(tag)
        except ManagedSubscriptionError as exc:
            raise InvalidResource(str(exc)) from exc

    async def routing(self, config, source):
        try:
            routing = await routing_from_editor(self.db, source)
            return replace_routing(config, routing), len(routing["rules"])
        except ValueError as exc:
            raise InvalidResource(str(exc)) from exc

    def users(self, config, tag, users):
        try:
            return replace_inbound_users(config, tag, users)
        except ValueError as exc:
            raise InvalidResource(str(exc)) from exc


class SQLCertificateBindings:
    def __init__(self, db):
        self.db = db

    async def targets(self, limit):
        agents, state = node_agent_registrations.c, node_agent_xray_desired.c
        query = select(agents.node_uuid, agents.display_name, agents.capabilities, state.config, state.generation,
                       state.runtime_status, state.source_core_id).join(
            node_agent_xray_desired, agents.node_uuid == state.node_uuid
        ).where(agents.status == "approved").order_by(agents.display_name, agents.node_uuid).limit(limit)
        rows = (await self.db.execute(query)).all()
        return len(rows), [TargetNode(row.node_uuid, row.display_name, row.source_core_id, row.generation,
                                       row.runtime_status, row.config) for row in rows
                           if "xray.protobuf.binary" in (row.capabilities or [])]

    async def binding_views(self, node=None):
        binding, preset = agent_tls_bindings.c, tls_presets.c
        common = (binding.inbound_tag, binding.preset_id, preset.name.label("preset_name"), preset.revision)
        columns = ((binding.node_uuid, *common) if node is None else
                   (*common, preset.fingerprint_sha256, preset.not_after))
        query = select(*columns).select_from(agent_tls_bindings.join(tls_presets, binding.preset_id == preset.id))
        query = (query.order_by(binding.node_uuid, binding.inbound_tag) if node is None else
                 query.where(binding.node_uuid == node))
        return [dict(row) for row in (await self.db.execute(query)).mappings().all()]

    async def has_preset(self, preset):
        return await self.db.scalar(select(tls_presets.c.id).where(tls_presets.c.id == preset)) is not None

    async def approved_nodes(self, preset, limit):
        binding, agent = agent_tls_bindings.c, node_agent_registrations.c
        query = select(binding.node_uuid).join(node_agent_registrations, agent.node_uuid == binding.node_uuid).where(
            binding.preset_id == preset, agent.status == "approved",
        ).distinct().order_by(binding.node_uuid).limit(limit)
        return list((await self.db.execute(query)).scalars().all())

    def has_tls_inbound(self, config, tag):
        return xray_tls_inbound(config, tag)

    async def bind(self, node, tag, preset):
        table = agent_tls_bindings
        identity = (table.c.node_uuid == node, table.c.inbound_tag == tag)
        prior = await self.db.scalar(select(table.c.preset_id).where(*identity))
        stmt = (update(table).where(*identity).values(preset_id=preset) if prior else
                insert(table).values(node_uuid=node, inbound_tag=tag, preset_id=preset))
        await self.db.execute(stmt)

    async def remove(self, node, tag):
        table = agent_tls_bindings
        removed = await self.db.execute(delete(table).where(table.c.node_uuid == node, table.c.inbound_tag == tag))
        return removed.rowcount == 1

    async def refresh(self, node):
        return await queue_xray_refresh(self.db, node)
