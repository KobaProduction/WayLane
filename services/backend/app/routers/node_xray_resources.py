"""Existing core-editor routing and encrypted TLS presets -> Agent desired-state."""

import copy
import json
from datetime import UTC, datetime, timedelta
from uuid import UUID

from sqlalchemy import select, update
from sqlalchemy.engine import RowMapping
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.base import begin_immediate_if_sqlite
from app.db.models import (
    CoreConfig,
    CoreType,
    node_agent_operations,
    node_agent_registrations,
    node_agent_xray_desired,
)
from app.db.tls import agent_tls_bindings, tls_presets
from app.node_events import append_node_event
from app.node_operations import ACTIVE_STATUSES
from app.operation.core_presets import hydrate_core_preset_config
from app.operation.tls_presets import decrypt_private_key
from app.xray_assignment_fanout.application import queue_assigned_xray
from app.xray_assignment_fanout.domain import MAX_ASSIGNMENTS, AssignedRuntime, AssignmentFence, QueuedAssignment
from app.xray_resources.application import queue_runtime_refresh
from app.xray_resources.domain import Refresh, RefreshCandidate


def xray_tls_inbound(config: dict, tag: str) -> bool:
    return any(isinstance(item, dict) and item.get("tag") == tag
               and (item.get("streamSettings") or {}).get("security") == "tls"
               for item in config.get("inbounds", []))


def replace_routing(config: dict, routing: dict) -> dict:
    """Same Xray JSON routing format persisted by the WayLane Core Editor."""
    if not isinstance(routing, dict):
        raise ValueError("Routing must be an Xray routing object")
    rules = routing.get("rules")
    if not isinstance(rules, list) or len(rules) > 2048:
        raise ValueError("Routing rules must be a bounded list")
    if len(json.dumps(routing, ensure_ascii=False)) > 256000:
        raise ValueError("Routing rules are too large")
    result = copy.deepcopy(config)
    if not isinstance(result.get("inbounds"), list) or not isinstance(result.get("outbounds"), list):
        raise ValueError("Xray config is missing inbounds/outbounds")
    result["routing"] = copy.deepcopy(routing)
    if len(json.dumps(result, ensure_ascii=False)) > 512000:
        raise ValueError("Xray config exceeds supported limit")
    return result


async def routing_from_editor(db: AsyncSession, core_id: int) -> dict:
    """Read the existing editor's CoreConfig, not a parallel rule registry."""
    core = await db.get(CoreConfig, core_id)
    if core is None or getattr(core, "type", None) != "xray":
        raise ValueError("Xray Core Editor configuration not found")
    source = json.loads(core.config) if isinstance(core.config, str) else core.config
    if not isinstance(source, dict) or not isinstance(source.get("routing"), dict):
        raise ValueError("Saved Xray core has no routing configuration")
    return source["routing"]


def validate_local_proxy_exposure(config: dict) -> None:
    """Do not accidentally create a public unauthenticated HTTP/SOCKS proxy.

    This validates only the exposure boundary; Xray remains responsible for
    validating the complete protocol-specific configuration on deploy.
    """
    for inbound in config.get("inbounds", []):
        if not isinstance(inbound, dict):
            continue
        protocol = inbound.get("protocol")
        if protocol not in {"http", "socks", "mixed"}:
            continue
        listen = str(inbound.get("listen") or "0.0.0.0").strip().lower()
        if listen in {"127.0.0.1", "::1", "localhost"}:
            continue
        settings = inbound.get("settings") or {}
        if not isinstance(settings, dict):
            raise ValueError("Public HTTP/SOCKS proxy settings must be an object")
        accounts = settings.get("accounts")
        protected = (
            protocol != "mixed"
            and isinstance(accounts, list)
            and len(accounts) > 0
            and all(isinstance(item, dict)
                    and isinstance(item.get("user"), str) and item["user"]
                    and isinstance(item.get("pass"), str) and item["pass"]
                    for item in accounts)
        )
        if protocol == "socks":
            protected = protected and settings.get("auth") == "password"
        if not protected:
            raise ValueError(
                "Refusing public unauthenticated HTTP/SOCKS proxy; bind to loopback "
                "or configure explicit per-user authentication"
            )


async def editor_core_json(db: AsyncSession, core_id: int) -> tuple[CoreConfig, dict]:
    """Read a saved Xray editor profile without exposing its managed secrets."""
    core = await db.get(CoreConfig, core_id)
    if core is None or core.type != CoreType.xray:
        raise ValueError("Saved Xray Core Editor profile not found")
    source = json.loads(core.config) if isinstance(core.config, str) else core.config
    if (not isinstance(source, dict) or
            not isinstance(source.get("inbounds"), list) or
            not isinstance(source.get("outbounds"), list) or
            len(json.dumps(source, ensure_ascii=False).encode()) > 512_000):
        raise ValueError("Saved Xray Core Editor profile must contain valid inbounds/outbounds <= 500 KiB")
    validate_local_proxy_exposure(source)
    return core, copy.deepcopy(source)


async def node_facing_editor_core_json(db: AsyncSession, core_id: int, public_config: dict) -> dict:
    """Hydrate bound secrets only while preparing the authenticated Node payload.

    Desired state persists the public Core Editor projection, never decrypted
    REALITY or VLESS preset keys. The returned object must not be logged.
    """
    hydrated = await hydrate_core_preset_config(db, json.dumps(public_config), core_id)
    config = json.loads(hydrated)
    if len(json.dumps(config, ensure_ascii=False).encode()) > 512_000:
        raise ValueError("Hydrated Xray Core Editor profile exceeds the control limit")
    return config


async def materialize_node_xray_config(db: AsyncSession, node_uuid: str, desired: dict) -> dict | None:
    """Prepare the transient Xray WSS configuration from public source state.

    Encrypted preset secrets and eligible subscription credentials are
    materialized only in this request scope, never persisted to desired JSON.
    """
    from app.node_subscription_desired import inject_managed_subscriptions

    config = desired["config"]
    if not config:
        return None
    if desired["source_core_id"] is not None:
        config = await node_facing_editor_core_json(db, desired["source_core_id"], config)
    return await inject_managed_subscriptions(db, node_uuid, config)


def xray_assignment_control_fields() -> tuple:
    """The non-public columns shared by the assignment list and locked approval."""
    node = node_agent_registrations
    lifecycle = select(1).where(
        node_agent_operations.c.node_uuid == node.c.node_uuid,
        node_agent_operations.c.status.in_(tuple(ACTIVE_STATUSES)),
    ).exists()
    return (node.c.status.label("registration_status"), node.c.capabilities, node.c.last_seen_at,
            lifecycle.label("lifecycle_active"))


def xray_assignment_available(row, now: datetime) -> bool:
    """Offer targeted redeploy only for a current, settled Xray assignment."""
    seen = row["last_seen_at"]
    if seen is not None and seen.tzinfo is None:
        seen = seen.replace(tzinfo=UTC)
    return (row["registration_status"] == "approved"
            and seen is not None and seen >= now - timedelta(seconds=90)
            and "xray.protobuf.binary" in (row["capabilities"] or ())
            and row["runtime_status"] == "running"
            and row["action"] in {"deploy", "update", "reconfigure", "restart"}
            and row["generation"] == row["applied_generation"]
            and not row["lifecycle_active"])


async def _targeted_assignment_available(db: AsyncSession, row) -> bool:
    # The caller has already locked the desired and registration rows.
    # Read lifecycle state afterwards, since its writer locks registration too.
    control = (await db.execute(select(*xray_assignment_control_fields()).where(
        node_agent_registrations.c.node_uuid == row["node_uuid"],
    ))).mappings().one_or_none()
    return control is not None and xray_assignment_available({**row, **control}, datetime.now(UTC))


class _SqlAssignedXray:
    def __init__(self, db: AsyncSession, core_id: int) -> None:
        self.db = db
        self.core_id = core_id
        self._rows: dict[str, RowMapping] = {}

    async def lock_assignments(self, target: str | None) -> list[AssignedRuntime]:
        await begin_immediate_if_sqlite(self.db)
        rows = (await self.db.execute(
            select(node_agent_xray_desired)
            .join(node_agent_registrations,
                  node_agent_xray_desired.c.node_uuid == node_agent_registrations.c.node_uuid)
            .where(node_agent_xray_desired.c.source_core_id == self.core_id,
                   node_agent_registrations.c.status == "approved",
                   *([node_agent_xray_desired.c.node_uuid == target] if target is not None else []))
            .order_by(node_agent_xray_desired.c.node_uuid)
            .limit(MAX_ASSIGNMENTS + 1)
            .with_for_update()
        )).mappings().all()
        self._rows = {row["node_uuid"]: row for row in rows}
        return [AssignedRuntime(row["node_uuid"], row["generation"], row["runtime_status"],
                                row["applied_generation"]) for row in rows]

    async def target_available(self, node: str) -> bool:
        return await _targeted_assignment_available(self.db, self._rows[node])

    async def lock_revision(self) -> int | None:
        return await self.db.scalar(select(CoreConfig.revision).where(CoreConfig.id == self.core_id).with_for_update())

    async def validated_public_config(self) -> dict:
        _, public_config = await editor_core_json(self.db, self.core_id)
        # Reject any invalid managed reference before accepting a new generation.
        await node_facing_editor_core_json(self.db, self.core_id, public_config)
        return public_config

    async def queue(
        self, runtime: AssignedRuntime, next_state: QueuedAssignment,
        *, public_config: dict | None, write_config: bool,
    ) -> bool:
        values = {
            "generation": next_state.generation,
            "action": next_state.action,
            "runtime_status": "pending",
            "last_error": None,
            "updated_at": next_state.updated_at,
        }
        if write_config:
            values["config"] = copy.deepcopy(public_config)
        result = await self.db.execute(
            update(node_agent_xray_desired)
            .where(node_agent_xray_desired.c.node_uuid == runtime.node,
                   node_agent_xray_desired.c.generation == runtime.generation)
            .values(**values)
        )
        return result.rowcount == 1

    async def record_receipt(self, node: str, generation: int, identifier: UUID) -> None:
        await append_node_event(self.db, node, kind="desired_queued", status="pending", core_id="xray/default",
                                generation=generation, event_uuid=identifier)

    async def rollback(self) -> None:
        await self.db.rollback()

    async def commit(self) -> None:
        await self.db.commit()


async def queue_assigned_editor_cores(
    db: AsyncSession, core_id: int, *, restart_only: bool = False, live_update: bool = False,
    target: tuple[str, int, int] | None = None, receipt_id: UUID | None = None,
) -> int:
    """Dispatch a saved Xray profile to its explicitly assigned autonomous Nodes."""
    return await queue_assigned_xray(
        _SqlAssignedXray(db, core_id), lambda: datetime.now(UTC), restart_only=restart_only, live_update=live_update,
        target=AssignmentFence(*target) if target is not None else None, receipt_id=receipt_id,
    )

async def agent_tls_material(db: AsyncSession, uuid: str) -> list[dict]:
    """Private certificates go ONLY to the authenticated Agent endpoint."""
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


class _SQLRuntimeRefresh:
    def __init__(self, db: AsyncSession):
        self.db = db

    async def refresh_candidate(self, node: str) -> RefreshCandidate | None:
        fields = node_agent_xray_desired.c
        row = (await self.db.execute(
            select(fields.generation, fields.config, fields.runtime_status).where(fields.node_uuid == node)
        )).one_or_none()
        return RefreshCandidate(row.generation, bool(row.config), row.runtime_status) if row is not None else None

    async def queue_refresh(self, node: str, change: Refresh) -> None:
        await self.db.execute(
            update(node_agent_xray_desired).where(node_agent_xray_desired.c.node_uuid == node).values(**change.values())
        )


async def queue_xray_refresh(db: AsyncSession, uuid: str) -> bool:
    """Schedule a new generation without altering user-managed Xray JSON."""
    return await queue_runtime_refresh(_SQLRuntimeRefresh(db), uuid, lambda: datetime.now(UTC))
