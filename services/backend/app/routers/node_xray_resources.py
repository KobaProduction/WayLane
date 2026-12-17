"""Existing core-editor routing and encrypted TLS presets -> Agent desired-state."""

import copy
import json
from datetime import UTC, datetime, timedelta
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.engine import RowMapping
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.base import begin_immediate_if_sqlite
from app.db.models import (
    CoreConfig,
    CoreType,
    node_agent_registrations,
    node_agent_xray_desired,
)
from app.db.xray_assignment_view import xray_assignment_control_fields
from app.db.xray_desired import compare_write
from app.node_events import append_node_event
from app.xray_assignment_fanout.application import queue_assigned_xray
from app.xray_assignment_fanout.domain import MAX_ASSIGNMENTS, AssignedRuntime, AssignmentFence, QueuedAssignment
from app.xray_resources.adapters import (
    agent_tls_material as _agent_tls_material,
    materialize_node_xray_config as _materialize_node_xray_config,
    node_facing_editor_core_json,
    queue_xray_refresh as _queue_xray_refresh,
)
from app.xray_resources.domain import xray_tls_inbound as _xray_tls_inbound

agent_tls_material = _agent_tls_material
materialize_node_xray_config = _materialize_node_xray_config
queue_xray_refresh = _queue_xray_refresh
xray_tls_inbound = _xray_tls_inbound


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
                                row["applied_generation"], row["action"]) for row in rows]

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
        return await compare_write(self.db, runtime.node, runtime.generation, values)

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
