"""Local SQL/catalog adapters and authenticated runtime payload readers."""

import copy
import json
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime

from sqlalchemy import delete, insert, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.base import begin_immediate_if_sqlite
from app.db.core_occupancy import power_in_flight
from app.db.models import (
    CoreConfig,
    CoreType,
    ProxyInbound,
    node_agent_registrations,
    node_agent_xray_desired,
    node_agent_xray_managed_inbounds,
)
from app.db.tls import agent_tls_bindings, tls_presets
from app.db.xray_desired import compare_write
from app.node_subscription_sync.domain import manual_sync_unsettled
from app.xray_admission_projection.adapters import managed_inbound_tags
from app.xray_admission_projection.domain import ManagedSubscriptionError, _inbound_map
from app.xray_control.ports import AgentExchange
from app.xray_resources.application import queue_runtime_refresh
from app.xray_resources.domain import (
    InvalidResource,
    Refresh,
    RefreshCandidate,
    Snapshot,
    TargetNode,
    validate_editor_core,
    xray_tls_inbound,
)


def sql_agent_exchange(db: AsyncSession) -> AgentExchange:
    """Bind the existing Agent materialization port to private backend readers."""
    from app.xray_control.adapters import SQLAgentExchange

    return SQLAgentExchange(db, hydrate_desired=materialize_node_xray_config, read_certificates=agent_tls_material)


async def editor_core_json(db: AsyncSession, core_id: int) -> tuple[CoreConfig, dict]:
    """Read a saved Xray editor profile without exposing its managed secrets."""
    core = await db.get(CoreConfig, core_id)
    if core is None or core.type != CoreType.xray:
        raise ValueError("Saved Xray Core Editor profile not found")
    return core, copy.deepcopy(validate_editor_core(core.config))


async def node_facing_editor_core_json(db: AsyncSession, core_id: int, public_config: dict) -> dict:
    """Hydrate bound secrets only while preparing the authenticated Node payload.

    Desired state persists the public Core Editor projection, never decrypted
    REALITY or VLESS preset keys. The returned object must not be logged.
    """
    from app.core_preset_management.adapters.material import hydrate_core_preset_config

    hydrated = await hydrate_core_preset_config(db, json.dumps(public_config), core_id)
    config = json.loads(hydrated)
    if len(json.dumps(config, ensure_ascii=False).encode()) > 512_000:
        raise ValueError("Hydrated Xray Core Editor profile exceeds the control limit")
    return config


async def materialize_node_xray_config(
    db: AsyncSession, node_uuid: str, desired: dict, *, managed_tags: list[str] | None = None,
) -> dict | None:
    """Prepare the transient Xray WSS configuration from public source state.

    Encrypted preset secrets and eligible subscription credentials are
    materialized only in this request scope, never persisted to desired JSON.
    """
    from app.xray_admission_projection.adapters import inject_managed_subscriptions

    config = desired["config"]
    if not config:
        return None
    if desired["source_core_id"] is not None:
        config = await node_facing_editor_core_json(db, desired["source_core_id"], config)
    return await inject_managed_subscriptions(db, node_uuid, config, managed_tags=managed_tags)


async def agent_tls_material(db: AsyncSession, uuid: str) -> list[dict]:
    """Private certificates go only to a caller that authenticated the Agent."""
    from app.tls_material.adapters.vault import decrypt_private_key

    rows = (await db.execute(select(
        agent_tls_bindings.c.inbound_tag,
        tls_presets.c.revision, tls_presets.c.certificate_pem,
        tls_presets.c.encrypted_private_key,
    ).select_from(agent_tls_bindings.join(
        tls_presets, agent_tls_bindings.c.preset_id == tls_presets.c.id
    )).where(agent_tls_bindings.c.node_uuid == uuid))).all()
    # Limit the secret response. A misconfigured large certificate registry
    # must fail closed rather than overflow the Agent response decoder.
    if len(rows) > 16 or sum(len(cert) + len(cipher) for _, _, cert, cipher in rows) > 1_000_000:
        raise ValueError("Too many or oversized TLS certificates for a single Agent")
    return [{"inbound_tag": tag, "revision": revision,
             "certificate": certificate, "private_key": decrypt_private_key(ciphertext)}
            for tag, revision, certificate, ciphertext in rows]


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

    async def queue(self, node, generation, config=None, *, expected_runtime_status):
        if await _power_busy(self.db, node, generation - 1):
            return False
        options = {} if config is None else {"config": config}
        return await compare_write(self.db, node, generation - 1, {
            **options, "generation": generation, "action": "reconfigure", "runtime_status": "pending",
            "last_error": None, "updated_at": datetime.now(UTC),
        }, expected_runtime_status=expected_runtime_status)

    async def rollback(self):
        await self.db.rollback()

    async def commit(self):
        await self.db.commit()


class SQLDocuments:
    def __init__(
        self, db: AsyncSession, *,
        read_routing: Callable[[AsyncSession, int], Awaitable[dict]],
        apply_routing: Callable[[dict, dict], dict],
        apply_users: Callable[[dict, str, list[dict]], dict],
    ):
        self.db = db
        self.read_routing, self.apply_routing, self.apply_users = read_routing, apply_routing, apply_users

    def inbound(self, config, tag):
        try:
            return _inbound_map(config).get(tag)
        except ManagedSubscriptionError as exc:
            raise InvalidResource(str(exc)) from exc

    async def routing(self, config, source):
        try:
            routing = await self.read_routing(self.db, source)
            return self.apply_routing(config, routing), len(routing["rules"])
        except ValueError as exc:
            raise InvalidResource(str(exc)) from exc

    def users(self, config, tag, users):
        try:
            return self.apply_users(config, tag, users)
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
        # Existence survives the binding write. Rotation publication takes an exclusive parent lock.
        query = select(tls_presets.c.id).where(tls_presets.c.id == preset)
        return await self.db.scalar(query.with_for_update(read=True, key_share=True)) is not None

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

    async def refresh(self, node, *, expected_generation=None):
        return await queue_xray_refresh(self.db, node, expected_generation=expected_generation)


async def _power_busy(db, node, generation):
    fields = node_agent_xray_desired.c
    await db.execute(select(fields.node_uuid).where(fields.node_uuid == node).with_for_update())
    return await db.scalar(select(power_in_flight("xray", node, generation)))


class _SQLRuntimeRefresh:
    def __init__(self, db: AsyncSession):
        self.db = db

    async def refresh_candidate(self, node: str) -> RefreshCandidate | None:
        fields = node_agent_xray_desired.c
        row = (await self.db.execute(
            select(fields.generation, fields.config, fields.runtime_status, fields.action,
                   fields.applied_generation).where(fields.node_uuid == node)
        )).one_or_none()
        return None if row is None else RefreshCandidate(
            row.generation, bool(row.config), row.runtime_status, row.action,
            manual_sync_blocked=manual_sync_unsettled(
                row.action, row.runtime_status, row.generation, row.applied_generation,
            ),
        )

    async def queue_refresh(self, node: str, current: RefreshCandidate, change: Refresh) -> bool:
        if await _power_busy(self.db, node, current.generation):
            return False
        return await compare_write(self.db, node, current.generation, change.values(),
                                   expected_runtime_status=current.runtime_status)


async def queue_xray_refresh(db: AsyncSession, uuid: str, *, expected_generation: int | None = None) -> bool:
    """Schedule a new generation without altering user-managed Xray JSON."""
    return await queue_runtime_refresh(
        _SQLRuntimeRefresh(db), uuid, lambda: datetime.now(UTC), expected_generation=expected_generation,
    )
