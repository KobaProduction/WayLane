"""Optional WayLane Node Agent enrollment. No production core/host changes are made."""

import base64
import hashlib
import hmac
import re
import secrets
from datetime import UTC, datetime, timedelta
from ipaddress import IPv4Address, IPv6Address, ip_address, ip_network
from typing import Any, Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, Header, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator
from sqlalchemy import delete, func, insert, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.wireguard import WireGuardConfig
from app.db.base import begin_immediate_if_sqlite, get_db
from app.db.crud.settings import read_blazecore_traffic_accounting
from app.db.models import (
    Group,
    ProxyInbound,
    node_agent_awg_desired,
    node_agent_blazecore_desired,
    node_agent_blazecore_groups,
    node_agent_blazecore_profiles,
    node_agent_blazecore_usage,
    node_agent_events,
    node_agent_operations,
    node_agent_registrations,
    node_agent_xray_desired,
    node_agent_xray_managed_inbounds,
    node_agent_xray_usage_cursors,
    node_discovery_invitations,
)
from app.db.tls import agent_tls_bindings, tls_presets
from app.models.admin import AdminDetails
from app.node_awg_contract import AWG_ENDPOINT_CAPABILITY, requires_peer_endpoint, validate_peer_endpoint
from app.node_blazecore_access import invalidate_blaze_billing, lock_running_blaze
from app.node_blazecore_contract import (
    BLAZE_CAPABILITY,
    BLAZE_MANAGEMENT_CAPABILITY,
    BLAZE_MAX_GENERATION,
    BLAZE_RELEASE_SELECTION_CAPABILITY,
    BLAZE_STABLE_IMAGE,
    BlazeDesiredInput,
    blaze_pilot_config,
)
from app.node_blazecore_native import (
    BlazeNativeEditorInput,
    read_native_editor,
    set_native_editor,
)
from app.node_blazecore_profile import (
    BLAZE_PROFILE_CAPABILITY,
    BlazeProfileInput,
    load_certificate,
    public_profile,
)
from app.node_image_repositories import valid_pinned_image
from app.node_operations import NodeOperationInput
from app.node_registry_settings import RegistryDefault, RegistryDelete, RegistryUpdate
from app.node_shared_ghcr import SharedGHCRWrite, clear_shared_ghcr, save_shared_ghcr, shared_ghcr_metadata
from app.node_subscription_desired import (
    MAX_MANAGED_INBOUNDS,
    SUPPORTED_PROTOCOLS,
    ManagedSubscriptionError,
    managed_inbound_tags,
    validate_managed_inbound_baseline,
)
from app.operation.core_presets import CorePresetError
from app.utils.crypto import validate_wireguard_key

from .authentication import require_permission
from .node_xray_resources import (
    agent_tls_material,
    editor_core_json,
    materialize_node_xray_config,
    node_facing_editor_core_json,
    queue_xray_refresh,
    replace_routing,
    routing_from_editor,
    xray_assignment_available,
    xray_assignment_control_fields,
    xray_tls_inbound,
)
from .xray_inbound_users import replace_inbound_users

node_control_router = APIRouter(prefix="/api/node-control", tags=["Node control"])
node_registry_router = APIRouter(prefix="/api/node-registry", tags=["Nodes"])


def digest(raw: str) -> str:
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def date(value: datetime | None) -> datetime | None:
    return value.replace(tzinfo=UTC) if value is not None and value.tzinfo is None else value


def observed_ip(request: Request) -> str | None:
    # Deliberately ignore untrusted X-Forwarded-For.
    return request.client.host if request.client else None


class InvitationInput(BaseModel):
    label: str = Field(min_length=1, max_length=120)
    lifetime_hours: int | None = Field(default=None, ge=1, le=8760)
    auto_approve: bool = False


class InvitationSettings(BaseModel):
    model_config = ConfigDict(extra="forbid")
    label: str | None = Field(default=None, min_length=1, max_length=120)
    auto_approve: bool | None = None
    enabled: bool | None = None
    lifetime_hours: int | None = Field(default=None, ge=0, le=8760)


class InvitationRotate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    lifetime_hours: int | None = Field(default=None, ge=0, le=8760)


@node_registry_router.post("/classic", status_code=201)
async def create_classic_node(
    db: AsyncSession = Depends(get_db), _: AdminDetails = Depends(require_permission("nodes", "create"))
):
    """Provision a Classic Node; its real hostname arrives via authenticated telemetry."""
    now = datetime.now(UTC)
    node_uuid = uuid4()
    # The host name is only known after the Node connects. Never ask for a
    # manually configured name: display this temporary label until telemetry.
    name = f"node-{node_uuid}"
    raw = "wl_node_" + str(node_uuid) + "_" + secrets.token_urlsafe(32)
    await db.execute(
        insert(node_agent_registrations).values(
            node_uuid=str(node_uuid),
            secret_hash=digest(raw),
            invitation_id=None,
            display_name=name,
            agent_version="unknown",
            status="approved",
            capabilities=[],
            created_at=now,
            last_seen_at=None,
        )
    )
    await db.commit()
    return {"node_uuid": str(node_uuid), "node_token": raw, "status": "approved"}


class Enrollment(BaseModel):
    model_config = ConfigDict(extra="forbid")
    node_uuid: UUID
    display_name: str = Field(min_length=1, max_length=128)
    node_secret: str = Field(min_length=43, max_length=128)
    node_version: str = Field(min_length=1, max_length=32)

    @field_validator("node_secret")
    @classmethod
    def secure_identity(cls, raw: str) -> str:
        try:
            decoded = base64.urlsafe_b64decode(raw + "=" * (-len(raw) % 4))
        except Exception as exc:
            raise ValueError("invalid agent secret") from exc
        if len(decoded) < 32:
            raise ValueError("agent secret must contain 32 random bytes")
        return raw


class NodeMachineMetrics(BaseModel):
    model_config = ConfigDict(extra="forbid")
    scope: Literal["agent-runtime"] = "agent-runtime"
    hostname: str = Field(min_length=1, max_length=128)
    os: str = Field(min_length=1, max_length=32)
    arch: str = Field(min_length=1, max_length=32)
    cpu_logical_count: int = Field(ge=1, le=4096)
    memory_total_bytes: int = Field(ge=0)
    memory_available_bytes: int = Field(ge=0)
    disk_total_bytes: int = Field(ge=0)
    disk_free_bytes: int = Field(ge=0)
    load_1: float = Field(ge=0, le=100000)
    uptime_seconds: float = Field(ge=0, le=1000000000)


class Heartbeat(BaseModel):
    model_config = ConfigDict(extra="forbid")
    node_uuid: UUID
    node_version: str = Field(min_length=1, max_length=32)
    node_image: str | None = None
    reported_ipv4: str | None = None
    reported_ipv6: str | None = None
    capabilities: list[str] = Field(default_factory=list, max_length=32)
    machine_metrics: NodeMachineMetrics | None = None

    @field_validator("node_image")
    @classmethod
    def known_node_image(cls, value: str | None) -> str | None:
        if value not in (None, "", "waylane-node-seed:bootstrap") and not valid_pinned_image(value):
            raise ValueError("Node image must be an approved immutable digest")
        return value or None

    @field_validator("reported_ipv4", "reported_ipv6")
    @classmethod
    def literal_ip(cls, value: str | None, info) -> str | None:
        if value is None:
            return None
        try:
            parsed = ip_address(value)
        except ValueError as exc:
            raise ValueError("invalid IP address") from exc
        family = IPv4Address if info.field_name == "reported_ipv4" else IPv6Address
        if not isinstance(parsed, family) or not parsed.is_global:
            raise ValueError("must be a globally routable address of the correct family")
        return str(parsed)

    @field_validator("capabilities")
    @classmethod
    def valid_capabilities(cls, names: list[str]) -> list[str]:
        if len(set(names)) != len(names) or any(not n or len(n) > 64 for n in names):
            raise ValueError("invalid capabilities")
        return names


@node_registry_router.post("/discovery-tokens", status_code=201)
async def create_invitation(
    body: InvitationInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "create")),
):
    raw = "wl_disc_" + secrets.token_urlsafe(32)
    now = datetime.now(UTC)
    expires = now + timedelta(hours=body.lifetime_hours) if body.lifetime_hours else None
    result = await db.execute(
        insert(node_discovery_invitations).values(
            token_hash=digest(raw),
            label=body.label,
            created_at=now,
            expires_at=expires,
            revoked="0",
            auto_approve="1" if body.auto_approve else "0",
        )
    )
    await db.commit()
    # Token is returned exactly once to an authorized admin; only hash is stored.
    return {
        "id": result.inserted_primary_key[0],
        "discovery_token": raw,
        "expires_at": expires,
        "auto_approve": body.auto_approve,
    }


@node_registry_router.get("/discovery-tokens")
async def list_invitations(
    db: AsyncSession = Depends(get_db), _: AdminDetails = Depends(require_permission("nodes", "read"))
):
    data = await db.execute(
        select(
            node_discovery_invitations.c.id,
            node_discovery_invitations.c.label,
            node_discovery_invitations.c.created_at,
            node_discovery_invitations.c.expires_at,
            node_discovery_invitations.c.revoked,
            node_discovery_invitations.c.auto_approve,
        ).order_by(node_discovery_invitations.c.id.desc())
    )
    return {"invitations": [dict(row) for row in data.mappings()]}


@node_registry_router.patch("/discovery-tokens/{invitation_id}")
async def update_invitation(
    invitation_id: int, body: InvitationSettings,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "update")),
):
    """Manage enrollment policy without ever exposing the invitation secret."""
    changes = {}
    if body.label is not None:
        changes["label"] = body.label
    if body.auto_approve is not None:
        changes["auto_approve"] = "1" if body.auto_approve else "0"
    if body.enabled is not None:
        changes["revoked"] = "0" if body.enabled else "1"
    if body.lifetime_hours is not None:
        changes["expires_at"] = (datetime.now(UTC) + timedelta(hours=body.lifetime_hours)
                                 if body.lifetime_hours else None)
    if not changes:
        raise HTTPException(422, "No invitation settings supplied")
    await begin_immediate_if_sqlite(db)
    result = await db.execute(update(node_discovery_invitations).where(
        node_discovery_invitations.c.id == invitation_id).values(**changes))
    if not result.rowcount:
        raise HTTPException(404, "Unknown invitation")
    await db.commit()
    return {"updated": True}


@node_registry_router.post("/discovery-tokens/{invitation_id}/rotate")
async def rotate_invitation(
    invitation_id: int, body: InvitationRotate,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "update")),
):
    """Replace a Discovery secret, preserving enrollment identity and policy."""
    raw = "wl_disc_" + secrets.token_urlsafe(32)
    now = datetime.now(UTC)
    await begin_immediate_if_sqlite(db)
    changes = {"token_hash": digest(raw),
               "expires_at": (now + timedelta(hours=body.lifetime_hours)
                              if body.lifetime_hours else None)}
    result = await db.execute(update(node_discovery_invitations).where(
        node_discovery_invitations.c.id == invitation_id).values(**changes))
    if not result.rowcount:
        raise HTTPException(404, "Unknown invitation")
    await db.commit()
    # One-time operator display; no plaintext is stored in the database.
    return {"id": invitation_id, "discovery_token": raw,
            "expires_at": changes.get("expires_at")}


@node_registry_router.post("/discovery-tokens/{invitation_id}/revoke")
async def revoke_invitation(
    invitation_id: int,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "update")),
):
    result = await db.execute(
        update(node_discovery_invitations).where(node_discovery_invitations.c.id == invitation_id).values(revoked="1")
    )
    if not result.rowcount:
        raise HTTPException(404, "Unknown invitation")
    await db.commit()
    return {"revoked": True}


@node_registry_router.get("/tokens/ghcr")
async def get_shared_ghcr_token_metadata(
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "read")),
):
    """Metadata only; the stored GHCR token is never returned by the API."""
    return await shared_ghcr_metadata(db)


@node_registry_router.put("/tokens/ghcr")
async def replace_shared_ghcr_token(
    body: SharedGHCRWrite,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "update")),
):
    return await save_shared_ghcr(db, body)


@node_registry_router.delete("/tokens/ghcr")
async def remove_shared_ghcr_token(
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "update")),
):
    return await clear_shared_ghcr(db)


@node_registry_router.get("/nodes")
async def list_registrations(
    db: AsyncSession = Depends(get_db), _: AdminDetails = Depends(require_permission("nodes", "read"))
):
    columns = [
        node_agent_registrations.c.node_uuid,
        node_agent_registrations.c.display_name,
        node_agent_registrations.c.status,
        node_agent_registrations.c.agent_version,
        node_agent_registrations.c.node_image,
        node_agent_registrations.c.last_seen_at,
        node_agent_registrations.c.observed_ip,
        node_agent_registrations.c.reported_ipv4,
        node_agent_registrations.c.reported_ipv6,
        node_agent_registrations.c.capabilities,
        node_agent_registrations.c.machine_metrics,
        node_agent_registrations.c.invitation_id,
    ]
    rows = (await db.execute(select(*columns).order_by(node_agent_registrations.c.created_at.desc()))).mappings()
    result = []
    for row in rows:
        entry = dict(row)
        entry["connection_mode"] = "classic" if entry.pop("invitation_id") is None else "discovery"
        entry["node_version"] = entry.pop("agent_version")
        result.append(entry)
    return {"nodes": result}


@node_registry_router.get("/nodes/{node_uuid}/registries")
async def list_node_registries(
    node_uuid: UUID, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "read")),
):
    from app.node_registry_settings import public_registry_list
    return await public_registry_list(db, node_uuid)


@node_registry_router.put("/nodes/{node_uuid}/registries")
async def update_node_registry(
    node_uuid: UUID, body: RegistryUpdate, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "update")),
):
    from app.node_registry_settings import save_node_registry
    return await save_node_registry(db, node_uuid, body)


@node_registry_router.put("/nodes/{node_uuid}/registries/default")
async def set_default_node_registry(
    node_uuid: UUID, body: RegistryDefault, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "update")),
):
    from app.node_registry_settings import select_default_registry
    return await select_default_registry(db, node_uuid, body)


@node_registry_router.delete("/nodes/{node_uuid}/registries")
async def remove_node_registry(
    node_uuid: UUID, body: RegistryDelete, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "update")),
):
    from app.node_registry_settings import delete_node_registry
    return await delete_node_registry(db, node_uuid, body)


@node_registry_router.get("/nodes/{node_uuid}/operation")
async def get_node_lifecycle_operation(
    node_uuid: UUID,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "read")),
):
    """Sanitized progress for an operator-requested Node release/reconnect."""
    from app.node_operations import as_dict, expire_stale_node_operation
    if await db.scalar(select(node_agent_registrations.c.node_uuid).where(
        node_agent_registrations.c.node_uuid == str(node_uuid))) is None:
        raise HTTPException(404, "Node not registered")
    await expire_stale_node_operation(db, str(node_uuid))
    row = (await db.execute(select(node_agent_operations).where(
        node_agent_operations.c.node_uuid == str(node_uuid)))).mappings().one_or_none()
    return {"node_uuid": str(node_uuid), **as_dict(row)}


@node_registry_router.post("/nodes/{node_uuid}/operation", status_code=202)
async def trigger_node_lifecycle_operation(
    node_uuid: UUID,
    body: NodeOperationInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "update")),
):
    """Explicit operation generation; no host Docker or Agent reinstall."""
    from app.node_operations import queue_node_operation
    return await queue_node_operation(db, node_uuid, body)


@node_registry_router.get("/cores/{core_id}/assignments")
async def core_node_assignments(
    core_id: int,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "read")),
    __: AdminDetails = Depends(require_permission("cores", "read")),
):
    """Sanitized Xray Core assignments, not an outbound latency measurement."""
    if core_id < 1:
        raise HTTPException(422, "Core ID must be positive")
    rows = (await db.execute(
        select(
            node_agent_xray_desired.c.node_uuid,
            node_agent_xray_desired.c.config,
            node_agent_xray_desired.c.generation,
            node_agent_xray_desired.c.applied_generation,
            node_agent_xray_desired.c.runtime_status,
            node_agent_xray_desired.c.action,
            node_agent_registrations.c.display_name,
            *xray_assignment_control_fields(),
        )
        .join(node_agent_registrations,
              node_agent_registrations.c.node_uuid == node_agent_xray_desired.c.node_uuid)
        .where(node_agent_xray_desired.c.source_core_id == core_id)
        .order_by(node_agent_registrations.c.display_name)
        .limit(257)
    )).all()
    if len(rows) > 256:
        raise HTTPException(409, "Too many Nodes assigned to this Core")
    assignments = []
    now = datetime.now(UTC)
    for row in rows:
        config = row.config if isinstance(row.config, dict) else {}
        outbounds = config.get("outbounds") if isinstance(config.get("outbounds"), list) else []
        tags = sorted({
            item["tag"] for item in outbounds
            if isinstance(item, dict) and isinstance(item.get("tag"), str) and item["tag"]
        })
        assignments.append({
            "node_uuid": row.node_uuid,
            "display_name": row.display_name,
            "registration_status": row.registration_status,
            "runtime_status": row.runtime_status,
            "apply_available": xray_assignment_available(row._mapping, now),
            "generation": row.generation,
            "applied_generation": row.applied_generation,
            "outbound_tags": tags[:256],
            "latency_supported": False,
        })
    return {"assignments": assignments}


@node_registry_router.get("/nodes/{node_uuid}/events")
async def list_node_control_events(
    node_uuid: UUID,
    limit: int = 200,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "logs")),
):
    """Bounded control-event history instead of legacy Node RPC SSE logs.

    This is diagnostic metadata from the authenticated control plane, not
    untrusted raw Xray traffic logs or privileged command output.
    """
    if not 1 <= limit <= 500:
        raise HTTPException(422, "Event limit must be between 1 and 500")
    if await db.scalar(select(node_agent_registrations.c.node_uuid).where(
            node_agent_registrations.c.node_uuid == str(node_uuid))) is None:
        raise HTTPException(404, "Node not registered")
    events = (await db.execute(select(node_agent_events)
        .where(node_agent_events.c.node_uuid == str(node_uuid))
        .order_by(node_agent_events.c.created_at.desc(),
                  node_agent_events.c.event_uuid.desc())
        .limit(limit))).mappings().all()
    return {"node_uuid": str(node_uuid), "events": [
        {"event_uuid": row["event_uuid"],
         "timestamp": row["created_at"],
         "kind": row["kind"], "status": row["status"],
         "core_id": row["core_id"], "generation": row["generation"]}
        for row in events
    ]}


@node_registry_router.get("/analytics/summary")
async def autonomous_nodes_summary(
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "stats")),
):
    """UUID-first Node telemetry; cumulative bytes are not link throughput."""
    from collections import defaultdict

    from app.db.models import node_agent_xray_usage_cursors

    registrations = (await db.execute(select(
        node_agent_registrations.c.node_uuid,
        node_agent_registrations.c.display_name,
        node_agent_registrations.c.status,
        node_agent_registrations.c.last_seen_at,
        node_agent_registrations.c.machine_metrics,
    ).order_by(node_agent_registrations.c.display_name).limit(513))).all()
    if len(registrations) > 512:
        raise HTTPException(409, "Too many Node registrations for a single summary")
    counters = (await db.execute(select(
        node_agent_xray_usage_cursors.c.node_uuid,
        node_agent_xray_usage_cursors.c.total_uplink,
        node_agent_xray_usage_cursors.c.total_downlink,
    ).limit(32_769))).all()
    if len(counters) > 32_768:
        raise HTTPException(409, "Too many Xray cursor records for a single summary")
    totals: dict[str, list[int]] = defaultdict(lambda: [0, 0])
    for node_uuid, uplink, downlink in counters:
        totals[node_uuid][0] += uplink
        totals[node_uuid][1] += downlink
    cutoff = datetime.now(UTC) - timedelta(seconds=90)
    rows = []
    for node in registrations:
        seen = date(node.last_seen_at)
        online = node.status == "approved" and seen is not None and seen >= cutoff
        metrics = node.machine_metrics if isinstance(node.machine_metrics, dict) else {}
        rows.append({
            "node_uuid": node.node_uuid,
            "display_name": node.display_name,
            "status": node.status,
            "wss_fresh": online,
            "last_seen_at": seen,
            "cpu_logical_count": metrics.get("cpu_logical_count"),
            "memory_total_bytes": metrics.get("memory_total_bytes"),
            "memory_available_bytes": metrics.get("memory_available_bytes"),
            "uptime_seconds": metrics.get("uptime_seconds"),
            "total_uplink": str(totals[node.node_uuid][0]),
            "total_downlink": str(totals[node.node_uuid][1]),
        })
    from app.db.crud.settings import read_traffic_accounting
    return {
        "billing_authoritative": False,
        "billing_enabled": (await read_traffic_accounting(db)).enabled,
        "traffic_kind": "cumulative_xray_stats_not_bandwidth_speed",
        "nodes": rows,
        "registered_nodes": len(registrations),
        "fresh_wss_nodes": sum(1 for node in rows if node["wss_fresh"]),
    }


@node_registry_router.get("/analytics/usage/hours")
async def autonomous_xray_usage_hours(
    node_uuid: UUID | None = None,
    subscription_uuid: UUID | None = None,
    days: int = 30,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "stats")),
):
    """Bounded per-Node and per-Subscription Xray history, not live link speed."""
    from app.db.models import node_agent_xray_usage_hours

    if not 1 <= days <= 90:
        raise HTTPException(422, "Usage window must be 1-90 days")
    query = select(node_agent_xray_usage_hours).where(
        node_agent_xray_usage_hours.c.bucket_start >= datetime.now(UTC) - timedelta(days=days)
    )
    if node_uuid is not None:
        query = query.where(node_agent_xray_usage_hours.c.node_uuid == str(node_uuid))
    if subscription_uuid is not None:
        query = query.where(node_agent_xray_usage_hours.c.subscription_uuid == subscription_uuid)
    result = (await db.execute(
        query.order_by(node_agent_xray_usage_hours.c.bucket_start.desc())
        .limit(5_001)
    )).mappings().all()
    if len(result) > 5_000:
        raise HTTPException(409, "Too many Xray usage records; narrow the filter")
    return {
        "billing_authoritative": False,
        "source": "xray-statsquery/private-wss",
        "granularity": "observation_utc_hour",
        "rows": [
            {
                "node_uuid": row["node_uuid"],
                "subscription_uuid": row["subscription_uuid"],
                "bucket_start": row["bucket_start"],
                "uplink": str(row["uplink"]),
                "downlink": str(row["downlink"]),
            }
            for row in result
        ],
    }


class NodeNameUpdate(BaseModel):
    """An operator-owned display name, independent from the Node hostname."""

    model_config = ConfigDict(extra="forbid")
    display_name: str = Field(min_length=1, max_length=128)

    @field_validator("display_name")
    @classmethod
    def normalize_name(cls, value: str) -> str:
        name = value.strip()
        if not name or any(ord(character) < 32 for character in name):
            raise ValueError("Node display name must contain printable characters")
        return name


@node_registry_router.patch("/nodes/{node_uuid}")
async def rename_registration(
    node_uuid: UUID,
    body: NodeNameUpdate,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "update")),
):
    """Rename a registered WayLane Node without recreating its identity."""
    result = await db.execute(
        update(node_agent_registrations)
        .where(node_agent_registrations.c.node_uuid == str(node_uuid))
        .values(display_name=body.display_name)
    )
    if result.rowcount != 1:
        raise HTTPException(404, "Unknown Node identity")
    await db.commit()
    return {"node_uuid": str(node_uuid), "display_name": body.display_name}


@node_registry_router.post("/nodes/{node_uuid}/approve")
async def approve(
    node_uuid: UUID,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "update")),
):
    await begin_immediate_if_sqlite(db)
    row = (
        await db.execute(
            select(node_agent_registrations.c.status).where(node_agent_registrations.c.node_uuid == str(node_uuid))
        )
    ).scalar_one_or_none()
    if row is None:
        raise HTTPException(404, "Unknown node identity")
    if row == "revoked":
        raise HTTPException(409, "Revoked node cannot be reapproved")
    await db.execute(
        update(node_agent_registrations)
        .where(node_agent_registrations.c.node_uuid == str(node_uuid))
        .values(status="approved")
    )
    await db.commit()
    return {"status": "approved", "node_uuid": str(node_uuid)}


@node_registry_router.post("/nodes/{node_uuid}/revoke")
async def revoke(
    node_uuid: UUID,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "update")),
):
    result = await db.execute(
        update(node_agent_registrations)
        .where(node_agent_registrations.c.node_uuid == str(node_uuid))
        .values(status="revoked")
    )
    if not result.rowcount:
        raise HTTPException(404, "Unknown node identity")
    await db.commit()
    return {"status": "revoked"}


@node_control_router.post("/enroll", status_code=201)
async def enroll(
    body: Enrollment, request: Request, x_discovery_token: str = Header(), db: AsyncSession = Depends(get_db)
):
    if not x_discovery_token.startswith("wl_disc_") or len(x_discovery_token) > 100:
        raise HTTPException(401, "Invalid invitation")
    await begin_immediate_if_sqlite(db)
    invitation = (
        (
            await db.execute(
                select(node_discovery_invitations)
                .where(node_discovery_invitations.c.token_hash == digest(x_discovery_token))
                .with_for_update()
            )
        )
        .mappings()
        .one_or_none()
    )
    now = datetime.now(UTC)
    if (
        not invitation
        or invitation["revoked"] != "0"
        or (invitation["expires_at"] is not None and date(invitation["expires_at"]) <= now)
    ):
        raise HTTPException(401, "Invalid invitation")
    prior = (
        (
            await db.execute(
                select(node_agent_registrations).where(node_agent_registrations.c.node_uuid == str(body.node_uuid))
            )
        )
        .mappings()
        .one_or_none()
    )
    if prior is not None:
        if prior["invitation_id"] != invitation["id"] or not hmac.compare_digest(
            prior["secret_hash"], digest(body.node_secret)
        ):
            raise HTTPException(409, "Identity already belongs to another registration")
        if prior["status"] == "revoked":
            raise HTTPException(403, "Node revoked")
        return {"node_uuid": str(body.node_uuid), "status": prior["status"]}
    registered = await db.scalar(
        select(func.count())
        .select_from(node_agent_registrations)
        .where(node_agent_registrations.c.invitation_id == invitation["id"])
    )
    if registered is not None and registered >= 256:
        raise HTTPException(429, "Invitation enrollment limit reached")
    try:
        await db.execute(
            insert(node_agent_registrations).values(
                node_uuid=str(body.node_uuid),
                secret_hash=digest(body.node_secret),
                invitation_id=invitation["id"],
                display_name=body.display_name,
                agent_version=body.node_version,
                status="approved" if invitation["auto_approve"] == "1" else "pending",
                observed_ip=observed_ip(request),
                capabilities=[],
                created_at=now,
                last_seen_at=now,
            )
        )
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(409, "Registration collision") from exc
    return {"node_uuid": str(body.node_uuid), "status": "approved" if invitation["auto_approve"] == "1" else "pending"}


@node_control_router.post("/heartbeat")
async def heartbeat(
    body: Heartbeat, request: Request, x_node_secret: str = Header(), db: AsyncSession = Depends(get_db)
):
    if len(x_node_secret) > 128 or x_node_secret.startswith("wl_agent_"):
        raise HTTPException(401, "Invalid node credentials")
    row = (
        (
            await db.execute(
                select(node_agent_registrations).where(node_agent_registrations.c.node_uuid == str(body.node_uuid))
            )
        )
        .mappings()
        .one_or_none()
    )
    if (
        row is None
        or (row["invitation_id"] is None and not x_node_secret.startswith(f"wl_node_{body.node_uuid}_"))
        or not hmac.compare_digest(row["secret_hash"], digest(x_node_secret))
    ):
        raise HTTPException(401, "Invalid node credentials")
    if row["status"] == "revoked":
        raise HTTPException(403, "Node revoked")
    # A transient IP lookup failure is NOT evidence that the prior public
    # address disappeared. Keep last-known values until a new valid IP arrives.
    changes = {
        "agent_version": body.node_version,
        "observed_ip": observed_ip(request),
        "capabilities": body.capabilities,
        "last_seen_at": datetime.now(UTC),
    }
    if body.machine_metrics is not None:
        changes["machine_metrics"] = body.machine_metrics.model_dump()
    if body.reported_ipv4 is not None:
        changes["reported_ipv4"] = body.reported_ipv4
    if body.reported_ipv6 is not None:
        changes["reported_ipv6"] = body.reported_ipv6
    await db.execute(
        update(node_agent_registrations)
        .where(node_agent_registrations.c.node_uuid == str(body.node_uuid))
        .values(**changes)
    )
    await db.commit()
    # No VPN core management or host-IP rewrite until acceptance.
    return {"status": row["status"], "allowed_operations": []}


# The desired-state protocol is intentionally independent of legacy PasarGuard
# nodes/cores. One monotonically increasing generation prevents replaying stale
# updates and retains the last desired state after Agent reconnection.
class XrayDesiredInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    action: Literal["deploy", "update", "restart", "stop", "reconfigure"]
    image_version: str | None = None
    config: dict[str, Any] | None = None
    region: str | None = Field(default=None, max_length=64)
    expected_generation: int | None = Field(default=None, ge=1)

    @field_validator("image_version")
    @classmethod
    def official_version(cls, value: str | None) -> str | None:

        if value is not None and not re.fullmatch(r"\d{2}\.\d{1,2}\.\d{1,2}", value):
            raise ValueError("Xray image version must be a pinned official release tag")
        return value

    @field_validator("config")
    @classmethod
    def xray_json(cls, value: dict[str, Any] | None) -> dict[str, Any] | None:
        import json

        if value is not None and (
            len(json.dumps(value)) > 512_000
            or not isinstance(value.get("inbounds"), list)
            or not isinstance(value.get("outbounds"), list)
        ):
            raise ValueError("Xray config must contain inbounds/outbounds and be <= 500 KiB")
        return value


class XrayReport(BaseModel):
    model_config = ConfigDict(extra="forbid")
    node_uuid: UUID
    generation: int = Field(ge=1)
    status: Literal["running", "stopped", "error", "requires_restart"]
    error: str | None = Field(default=None, max_length=300)


async def valid_agent(db: AsyncSession, node_uuid: UUID, agent_secret: str):
    if not agent_secret or len(agent_secret) > 128 or agent_secret.startswith("wl_agent_"):
        raise HTTPException(401, "Invalid node credential")
    row = (
        (
            await db.execute(
                select(node_agent_registrations).where(node_agent_registrations.c.node_uuid == str(node_uuid))
            )
        )
        .mappings()
        .one_or_none()
    )
    if (
        row is None
        or (row["invitation_id"] is None and not agent_secret.startswith(f"wl_node_{node_uuid}_"))
        or not hmac.compare_digest(row["secret_hash"], digest(agent_secret))
    ):
        raise HTTPException(401, "Invalid node credential")
    if row["status"] != "approved":
        raise HTTPException(403, "Node not approved")
    return row


@node_registry_router.put("/nodes/{node_uuid}/xray")
async def set_desired_xray(
    node_uuid: UUID,
    body: XrayDesiredInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "update_core")),
):
    await begin_immediate_if_sqlite(db)
    node = (
        await db.execute(
            select(node_agent_registrations.c.status).where(node_agent_registrations.c.node_uuid == str(node_uuid))
        )
    ).scalar_one_or_none()
    if node != "approved":
        raise HTTPException(409, "Only approved Nodes accept Xray changes")
    previous = (
        (await db.execute(select(node_agent_xray_desired).where(node_agent_xray_desired.c.node_uuid == str(node_uuid))))
        .mappings()
        .one_or_none()
    )
    if body.action == "reconfigure":
        if not previous or body.expected_generation is None or body.expected_generation != previous["generation"]:
            raise HTTPException(409, "Reload current Agent generation before a live change")
        if previous["runtime_status"] == "pending":
            raise HTTPException(409, "An Xray operation is already pending")
    config = body.config if body.config is not None else (previous["config"] if previous else None)
    if body.config is not None:
        tags = await managed_inbound_tags(db, str(node_uuid))
        try:
            validate_managed_inbound_baseline(body.config, tags)
        except ManagedSubscriptionError as exc:
            raise HTTPException(409, str(exc)) from exc
    if body.action in {"deploy", "update", "reconfigure"} and not config:
        raise HTTPException(422, "Xray configuration required on first deployment")
    if body.action in {"restart", "stop", "reconfigure"} and previous is None:
        raise HTTPException(409, "Xray has not been configured")
    version = body.image_version or (previous["image_version"] if previous else "26.10.21")
    generation = int(previous["generation"]) + 1 if previous else 1
    region = body.region if body.region is not None else (previous["region"] if previous else None)
    now = datetime.now(UTC)
    values = {
        "generation": generation,
        "action": body.action,
        "image_version": version,
        "config": config,
        "region": region,
        "source_core_id": (None if body.config is not None else previous["source_core_id"] if previous else None),
        "runtime_status": "pending",
        "last_error": None,
        "updated_at": now,
    }
    if previous:
        await db.execute(
            update(node_agent_xray_desired)
            .where(node_agent_xray_desired.c.node_uuid == str(node_uuid))
            .values(**values)
        )
    else:
        await db.execute(insert(node_agent_xray_desired).values(node_uuid=str(node_uuid), **values))
    await db.commit()
    return {
        "generation": generation,
        "status": "pending",
        "action": body.action,
        "image_version": version,
        "region": region,
    }


class EditorCoreDeployInput(BaseModel):
    """Apply a saved Xray Core Editor profile to an autonomous Node."""
    model_config = ConfigDict(extra="forbid")
    core_id: int = Field(ge=1)
    expected_generation: int = Field(ge=0)
    image_version: str | None = None

    @field_validator("image_version")
    @classmethod
    def official_version(cls, value: str | None) -> str | None:
        return XrayDesiredInput.official_version(value)


@node_registry_router.put("/nodes/{node_uuid}/xray/from-core")
async def deploy_editor_core(
    node_uuid: UUID,
    body: EditorCoreDeployInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "update_core")),
    __: AdminDetails = Depends(require_permission("cores", "read")),
):
    """Explicitly deploy a saved Core profile through desired state / WSS.

    Compare the generation under a database lock. Keep managed secrets in
    encrypted presets, hydrating them only for the authenticated Node frame.
    """
    await begin_immediate_if_sqlite(db)
    node = (
        await db.execute(select(node_agent_registrations.c.status, node_agent_registrations.c.capabilities)
                         .where(node_agent_registrations.c.node_uuid == str(node_uuid)))
    ).one_or_none()
    if node is None or node.status != "approved":
        raise HTTPException(409, "Only approved Nodes accept Xray profiles")
    if "xray.protobuf.binary" not in (node.capabilities or []):
        raise HTTPException(409, "Node does not advertise Xray binary control")
    previous = (
        (await db.execute(select(node_agent_xray_desired)
                          .where(node_agent_xray_desired.c.node_uuid == str(node_uuid))
                          .with_for_update()))
        .mappings().one_or_none()
    )
    generation = int(previous["generation"]) if previous else 0
    if generation != body.expected_generation:
        raise HTTPException(409, "Xray generation changed; reload Node status before deploying")
    if previous and previous["runtime_status"] == "pending":
        raise HTTPException(409, "Another Xray operation is already pending")
    try:
        core, public_config = await editor_core_json(db, body.core_id)
        validate_managed_inbound_baseline(public_config, await managed_inbound_tags(db, str(node_uuid)))
        checked = XrayDesiredInput(action="deploy", image_version=body.image_version, config=public_config)
        await node_facing_editor_core_json(db, core.id, public_config)
    except ValidationError as exc:
        # Pydantic error text can echo untrusted input, including private data.
        raise HTTPException(422, "Saved Xray Core Editor profile failed validation") from exc
    except (ValueError, CorePresetError) as exc:
        raise HTTPException(422, str(exc)) from exc
    values = {
        "generation": generation + 1,
        "action": "deploy",
        "image_version": checked.image_version or (previous["image_version"] if previous else "26.10.21"),
        "config": public_config,
        "source_core_id": core.id,
        "region": previous["region"] if previous else None,
        "runtime_status": "pending",
        "last_error": None,
        "updated_at": datetime.now(UTC),
    }
    if previous:
        await db.execute(update(node_agent_xray_desired)
                         .where(node_agent_xray_desired.c.node_uuid == str(node_uuid))
                         .values(**values))
    else:
        await db.execute(insert(node_agent_xray_desired).values(node_uuid=str(node_uuid), **values))
    await db.commit()
    return {"status": "pending", "action": "deploy", "generation": generation + 1,
            "source_core_id": core.id, "source_core_name": core.name}


class AWGDesiredInput(BaseModel):
    """Only the independently managed AmneziaWG 3.1 Core, not legacy RPC."""

    model_config = ConfigDict(extra="forbid")
    action: Literal["deploy", "reconfigure", "stop"]
    config: dict[str, Any] | None = None
    expected_generation: int | None = Field(default=None, ge=1)

    @field_validator("config")
    @classmethod
    def awg_core_config(cls, value: dict[str, Any] | None) -> dict[str, Any] | None:
        import json
        if value is None:
            return None
        if len(json.dumps(value)) > 256_000:
            raise ValueError("AmneziaWG config exceeds 256 KiB")
        allowed_keys = {
            "engine", "interface_name", "private_key", "listen_port", "address",
            "amnezia", "peers", "public_key", "mtu", "pre_shared_key",
        }
        if set(value) - allowed_keys:
            raise ValueError("unsupported AWG Core configuration fields")
        if value.get("engine") not in ("amneziawg", "wireguard"):
            raise ValueError("AWG Core requires an explicit AmneziaWG or plain WireGuard profile")
        if value["engine"] == "wireguard" and value.get("amnezia") is not None:
            raise ValueError("plain WireGuard must not contain obfuscation settings")
        if value.get("pre_shared_key"):
            raise ValueError("AWG pre-shared keys must be assigned per peer")
        core = WireGuardConfig(value)
        if len(core["interface_name"]) > 15 or len(core["address"]) > 16:
            raise ValueError("AWG interface name or address count exceeds engine limit")
        if isinstance(core["listen_port"], bool):
            raise ValueError("AWG listen_port must be an integer")  # noqa: TRY004 -- Pydantic field validator
        peers = core.get("peers", [])
        if not isinstance(peers, list) or len(peers) > 2048:
            raise ValueError("AWG peers must be a bounded list")
        seen = set()
        for peer in peers:
            if not isinstance(peer, dict) or set(peer) - {
                "public_key", "pre_shared_key", "allowed_ips", "persistent_keepalive_interval", "endpoint"
            }:
                raise ValueError("unsupported AWG peer fields")
            public_key = validate_wireguard_key(peer.get("public_key", ""), "public_key")
            if public_key in seen:
                raise ValueError("duplicate AWG peer public key")
            seen.add(public_key)
            if peer.get("pre_shared_key"):
                validate_wireguard_key(peer["pre_shared_key"], "pre_shared_key")
            allowed = peer.get("allowed_ips")
            if not isinstance(allowed, list) or not (1 <= len(allowed) <= 64):
                raise ValueError("AWG peer allowed_ips must contain 1-64 entries")
            for cidr in allowed:
                if not isinstance(cidr, str):
                    raise ValueError("AWG peer CIDR must be a string")  # noqa: TRY004 -- Pydantic field validator
                ip_network(cidr, strict=False)
            if "endpoint" in peer:
                validate_peer_endpoint(peer["endpoint"])
                if peer["endpoint"] == "":
                    del peer["endpoint"]
            keepalive = peer.get("persistent_keepalive_interval", 0)
            if isinstance(keepalive, bool) or not isinstance(keepalive, int) or not 0 <= keepalive <= 65535:
                raise ValueError("invalid AWG peer keepalive")
        return dict(core)


@node_registry_router.get("/nodes/{node_uuid}/awg")
async def get_desired_awg(
    node_uuid: UUID, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "read")),
):
    """Never return the server private key or peer pre-shared keys."""
    row = (await db.execute(select(node_agent_awg_desired).where(
        node_agent_awg_desired.c.node_uuid == str(node_uuid)))).mappings().one_or_none()
    if not row:
        return {"configured": False}
    return {
        "configured": True, "generation": row["generation"],
        "applied_generation": row["applied_generation"],
        "action": row["action"], "status": row["runtime_status"],
        "error_code": row["last_error"], "reported_at": row["reported_at"],
    }


@node_registry_router.put("/nodes/{node_uuid}/awg")
async def set_desired_awg(
    node_uuid: UUID, body: AWGDesiredInput, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "update_core")),
):
    """Capability-gated AWG desired generation independent from Xray.

    Until a Node has explicitly been enabled/accepted for AWG and advertises
    awg.protobuf.binary, the API always rejects mutations with 409.
    """
    await begin_immediate_if_sqlite(db)
    node = (await db.execute(select(
        node_agent_registrations.c.status, node_agent_registrations.c.capabilities,
    ).where(node_agent_registrations.c.node_uuid == str(node_uuid)))).one_or_none()
    if not node or node.status != "approved" or "awg.protobuf.binary" not in (node.capabilities or []):
        raise HTTPException(409, "Approved Node with accepted AWG capability required")
    previous = (await db.execute(select(node_agent_awg_desired).where(
        node_agent_awg_desired.c.node_uuid == str(node_uuid)))).mappings().one_or_none()
    if previous is not None:
        if body.expected_generation != previous["generation"]:
            raise HTTPException(409, "Reload current AWG generation before changing it")
        if previous["runtime_status"] == "pending":
            raise HTTPException(409, "An AWG operation is still pending")
    elif body.action != "deploy":
        raise HTTPException(409, "AWG must be deployed before changing it")
    if body.action == "reconfigure" and previous["runtime_status"] != "running":
        raise HTTPException(409, "AWG must be running for peer reconfiguration")
    if body.action == "deploy" and previous and previous["runtime_status"] == "running":
        raise HTTPException(409, "Stop AWG before deploying another interface")
    config = body.config if body.config is not None else (previous["config"] if previous else None)
    if body.action in {"deploy", "reconfigure"} and config is None:
        raise HTTPException(422, "AWG Core configuration required")
    if requires_peer_endpoint(config) and AWG_ENDPOINT_CAPABILITY not in (node.capabilities or []):
        raise HTTPException(409, "Node must support AWG peer endpoints before applying this profile")
    generation = previous["generation"] + 1 if previous else 1
    fields = {
        "generation": generation,
        "action": body.action,
        "config": config,
        "runtime_status": "pending",
        "last_error": None,
        "updated_at": datetime.now(UTC),
    }
    if previous:
        await db.execute(update(node_agent_awg_desired).where(
            node_agent_awg_desired.c.node_uuid == str(node_uuid)).values(**fields))
    else:
        await db.execute(insert(node_agent_awg_desired).values(node_uuid=str(node_uuid), **fields))
    await db.commit()
    return {"generation": generation, "status": "pending", "action": body.action}


@node_registry_router.get("/nodes/{node_uuid}/blazecore")
async def get_desired_blazecore(
    node_uuid: UUID, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "read")),
):
    row = (await db.execute(select(node_agent_blazecore_desired).where(
        node_agent_blazecore_desired.c.node_uuid == str(node_uuid)))).mappings().one_or_none()
    if not row:
        return {"configured": False, "experimental": True, "generation": 0}
    return {
        "configured": True, "experimental": True, "generation": row["generation"],
        "applied_generation": row["applied_generation"], "action": row["action"],
        "status": row["runtime_status"], "image": row["image"],
        "error_code": row["last_error"], "reported_at": row["reported_at"],
    }


async def _retain_blazecore_configuration(db: AsyncSession, node_uuid: str, generation: int) -> None:
    """Keep encrypted native material across an explicit Core image upgrade."""
    await db.execute(update(node_agent_blazecore_profiles).where(
        node_agent_blazecore_profiles.c.node_uuid == node_uuid,
    ).values(generation=generation, applied_revision=0, status="pending", last_error=None,
             epoch=None, native_generation=None, reported_at=None, updated_at=datetime.now(UTC)))
    await db.execute(update(node_agent_blazecore_groups).where(
        node_agent_blazecore_groups.c.node_uuid == node_uuid,
    ).values(generation=generation))


@node_registry_router.put("/nodes/{node_uuid}/blazecore")
async def set_desired_blazecore(
    node_uuid: UUID, body: BlazeDesiredInput, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "update_core")),
):
    """Queue only the fixed private SOCKS pilot; never public admission."""
    await begin_immediate_if_sqlite(db)
    node = (await db.execute(select(
        node_agent_registrations.c.status, node_agent_registrations.c.capabilities,
    ).where(node_agent_registrations.c.node_uuid == str(node_uuid)).with_for_update())).one_or_none()
    if not node or node.status != "approved" or BLAZE_CAPABILITY not in (node.capabilities or []):
        raise HTTPException(409, "Approved Node with BlazeCore pilot capability required")
    if body.action == "deploy" and BLAZE_MANAGEMENT_CAPABILITY not in (node.capabilities or []):
        raise HTTPException(409, "Node must support the BlazeCore management API")
    if (body.action == "deploy" and body.image != BLAZE_STABLE_IMAGE
            and BLAZE_RELEASE_SELECTION_CAPABILITY not in (node.capabilities or [])):
        raise HTTPException(409, "Node update required for BlazeCore release selection")
    table = node_agent_blazecore_desired
    previous = (await db.execute(select(table).where(
        table.c.node_uuid == str(node_uuid)).with_for_update())).mappings().one_or_none()
    generation = previous["generation"] if previous else 0
    if body.expected_generation != generation or generation >= BLAZE_MAX_GENERATION:
        raise HTTPException(409, "Reload current BlazeCore generation")
    if body.action == "deploy" and previous and previous["runtime_status"] != "stopped":
        raise HTTPException(409, "Confirm BlazeCore stop before deployment")
    if body.action == "stop" and previous is None:
        raise HTTPException(409, "BlazeCore has not been configured")
    # Explicit newer stop also reconciles a pending/interrupted deployment.
    fields = {
        "generation": generation + 1,
        "action": body.action,
        "image": body.image,
        "config": blaze_pilot_config(body.image) if body.action == "deploy" else None,
        "runtime_status": "pending", "last_error": None, "reported_at": None,
        "updated_at": datetime.now(UTC),
    }
    if previous:
        await db.execute(update(table).where(table.c.node_uuid == str(node_uuid)).values(**fields))
    else:
        await db.execute(insert(table).values(node_uuid=str(node_uuid), **fields))
    await invalidate_blaze_billing(db, str(node_uuid))
    # Keeping configuration is an explicit upgrade choice, never the default.
    if body.preserve_configuration:
        await _retain_blazecore_configuration(db, str(node_uuid), generation + 1)
    else:
        await db.execute(delete(node_agent_blazecore_profiles).where(
            node_agent_blazecore_profiles.c.node_uuid == str(node_uuid)))
        await db.execute(delete(node_agent_blazecore_groups).where(
            node_agent_blazecore_groups.c.node_uuid == str(node_uuid)))
    await db.commit()
    return {"generation": generation + 1, "status": "pending",
            "experimental": True, "action": body.action}


@node_registry_router.get("/nodes/{node_uuid}/blazecore/profile")
async def get_blazecore_profile(
    node_uuid: UUID, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "read")),
):
    row = (await db.execute(select(node_agent_blazecore_profiles).where(
        node_agent_blazecore_profiles.c.node_uuid == str(node_uuid)))).mappings().one_or_none()
    return public_profile(row)


@node_registry_router.put("/nodes/{node_uuid}/blazecore/profile")
async def set_blazecore_profile(
    node_uuid: UUID, body: BlazeProfileInput, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "update_core")),
    _tls_admin: AdminDetails = Depends(require_permission("cores", "update")),
):
    if await lock_running_blaze(db, str(node_uuid), body.expected_generation) is None:
        raise HTTPException(409, "Running Stable BlazeCore required")
    caps = await db.scalar(select(node_agent_registrations.c.capabilities).where(
        node_agent_registrations.c.node_uuid == str(node_uuid)))
    if BLAZE_PROFILE_CAPABILITY not in (caps or []):
        raise HTTPException(409, "Node must support BlazeCore profile reload")
    table = node_agent_blazecore_profiles
    old = (await db.execute(select(table).where(
        table.c.node_uuid == str(node_uuid)).with_for_update())).mappings().one_or_none()
    revision = old["revision"] if old else 0
    if revision != body.expected_revision or revision >= BLAZE_MAX_GENERATION:
        raise HTTPException(409, "Reload current profile revision")
    from app.core_configs_catalog.apply_plan import reject_queued
    from app.core_configs_catalog.document import is_document_source

    await reject_queued(db, str(node_uuid), body.expected_generation)
    if old and is_document_source(old.get("encrypted_native_config")):
        raise HTTPException(409, "A document profile requires a checked configuration operation")
    if old and old.get("encrypted_native_config"):
        native_ports = (old.get("native_summary") or {}).get("ports", [])
        if set(body.ports.values()) & set(native_ports):
            raise HTTPException(422, "TLS ports collide with the native configuration")
    certificate_revision = None
    if body.ports:
        try:
            cert, _ = await load_certificate(db, str(body.preset_id), body.host)
            certificate_revision = cert["revision"]
        except ValueError as exc:
            raise HTTPException(422, "TLS preset does not provide a valid certificate for the hostname") from exc
    fields = dict(generation=body.expected_generation, revision=revision + 1,
                  host=body.host, ports=body.ports,
                  preset_id=str(body.preset_id) if body.preset_id else None,
                  certificate_revision=certificate_revision, status="pending", last_error=None,
                  epoch=None, native_generation=None, reported_at=None, updated_at=datetime.now(UTC))
    if old:
        await db.execute(update(table).where(table.c.node_uuid == str(node_uuid)).values(**fields))
    else:
        await db.execute(insert(table).values(node_uuid=str(node_uuid), **fields))
    await invalidate_blaze_billing(db, str(node_uuid))
    await db.commit()
    return {"generation": body.expected_generation, "revision": revision + 1, "status": "pending"}



@node_registry_router.get("/nodes/{node_uuid}/blazecore/native")
async def get_blazecore_native_editor(
    node_uuid: UUID, response: Response, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "update_core")),
    _cores_admin: AdminDetails = Depends(require_permission("cores", "update")),
):
    # This explicit privileged request contains credentials. Never cache it.
    response.headers["Cache-Control"] = "no-store"
    return await read_native_editor(db, str(node_uuid))


@node_registry_router.put("/nodes/{node_uuid}/blazecore/native")
async def update_blazecore_native_editor(
    node_uuid: UUID, body: BlazeNativeEditorInput, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "update_core")),
    _cores_admin: AdminDetails = Depends(require_permission("cores", "update")),
):
    return await set_native_editor(db, str(node_uuid), body)


class BlazeGroupInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_generation: int = Field(strict=True, ge=1, le=BLAZE_MAX_GENERATION)
    group_id: int | None = Field(strict=True, gt=0, le=2**63 - 1)


@node_registry_router.get("/nodes/{node_uuid}/blazecore/access")
async def get_blazecore_access(
    node_uuid: UUID, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "read")),
):
    row = (await db.execute(select(node_agent_blazecore_groups).where(
        node_agent_blazecore_groups.c.node_uuid == str(node_uuid)))).mappings().one_or_none()
    return {"group_id": row["group_id"] if row else None,
            "generation": row["generation"] if row else None,
            "experimental": True, "billing": (await read_blazecore_traffic_accounting(db)).enabled}


@node_registry_router.put("/nodes/{node_uuid}/blazecore/access")
async def set_blazecore_access(
    node_uuid: UUID, body: BlazeGroupInput, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "update_core")),
):
    """Explicit pilot opt-in; use committed group membership, never manual grants."""
    if await lock_running_blaze(db, str(node_uuid), body.expected_generation) is None:
        raise HTTPException(409, "Running Stable BlazeCore with access capability required")
    if body.group_id is not None and await db.scalar(select(Group.id).where(
        Group.id == body.group_id, Group.is_disabled.is_(False))) is None:
        raise HTTPException(422, "Enabled subscription group required")
    await db.execute(delete(node_agent_blazecore_groups).where(
        node_agent_blazecore_groups.c.node_uuid == str(node_uuid)))
    if body.group_id is not None:
        await db.execute(insert(node_agent_blazecore_groups).values(
            node_uuid=str(node_uuid), group_id=body.group_id, generation=body.expected_generation))
    await invalidate_blaze_billing(db, str(node_uuid))
    await db.commit()
    return {"group_id": body.group_id, "generation": body.expected_generation,
            "experimental": True, "billing": (await read_blazecore_traffic_accounting(db)).enabled}


@node_registry_router.get("/nodes/{node_uuid}/blazecore/usage")
async def get_blazecore_usage(
    node_uuid: UUID, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "read")),
    limit: int = 100, offset: int = 0,
):
    if not 1 <= limit <= 500 or not 0 <= offset <= 100_000:
        raise HTTPException(422, "Invalid diagnostic usage page")
    table = node_agent_blazecore_usage
    rows = (await db.execute(select(table).where(table.c.node_uuid == str(node_uuid),
        table.c.observed_at.is_not(None)).order_by(
        table.c.epoch, table.c.subscription_uuid).limit(limit).offset(offset))).mappings()
    return {"billing": (await read_blazecore_traffic_accounting(db)).enabled,
            "items": [{key: row[key] for key in ("node_uuid", "epoch", "subscription_uuid",
                        "generation", "uplink", "downlink", "observed_at", "lease_expires_at")}
                      for row in rows]}



class EditorRoutingInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    core_id: int = Field(gt=0)
    expected_generation: int = Field(ge=1)


class AgentTLSBindingInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    preset_id: UUID
    expected_generation: int = Field(ge=1)


async def _mutable_xray(db: AsyncSession, node_uuid: UUID, expected_generation: int):
    node = await db.scalar(
        select(node_agent_registrations.c.status).where(node_agent_registrations.c.node_uuid == str(node_uuid))
    )
    if node != "approved":
        raise HTTPException(409, "Only approved Agents can change Xray resources")
    desired = (
        (await db.execute(select(node_agent_xray_desired).where(node_agent_xray_desired.c.node_uuid == str(node_uuid))))
        .mappings()
        .one_or_none()
    )
    if not desired or not isinstance(desired["config"], dict):
        raise HTTPException(409, "Xray must be configured first")
    if desired["generation"] != expected_generation or desired["runtime_status"] == "pending":
        raise HTTPException(409, "Xray state is stale or a change is pending")
    if desired["runtime_status"] == "stopped":
        raise HTTPException(409, "Xray is stopped; explicitly start it before applying resources")
    return desired


@node_registry_router.put("/nodes/{node_uuid}/xray/routing/from-core")
async def sync_editor_routing(
    node_uuid: UUID,
    body: EditorRoutingInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "update_core")),
):
    """Reuse saved Xray Core Editor routing, including balancers/rules."""
    await begin_immediate_if_sqlite(db)
    desired = await _mutable_xray(db, node_uuid, body.expected_generation)
    try:
        routing = await routing_from_editor(db, body.core_id)
        config = replace_routing(desired["config"], routing)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    await db.execute(
        update(node_agent_xray_desired)
        .where(node_agent_xray_desired.c.node_uuid == str(node_uuid))
        .values(
            config=config,
            generation=desired["generation"] + 1,
            action="reconfigure",
            last_error=None,
            runtime_status="pending",
            updated_at=datetime.now(UTC),
        )
    )
    await db.commit()
    return {
        "generation": desired["generation"] + 1,
        "status": "pending",
        "core_id": body.core_id,
        "rule_count": len(routing["rules"]),
    }


@node_registry_router.get("/tls-presets/targets")
async def list_agent_tls_targets(
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "read")),
):
    """Offer only UUID-first approved Node TLS inbounds to certificate UI.

    The raw Xray desired JSON contains client credentials and is never returned.
    """
    nodes = (
        await db.execute(
            select(
                node_agent_registrations.c.node_uuid,
                node_agent_registrations.c.display_name,
                node_agent_registrations.c.capabilities,
                node_agent_xray_desired.c.config,
                node_agent_xray_desired.c.generation,
                node_agent_xray_desired.c.runtime_status,
                node_agent_xray_desired.c.source_core_id,
            ).join(node_agent_xray_desired,
                   node_agent_registrations.c.node_uuid == node_agent_xray_desired.c.node_uuid)
            .where(node_agent_registrations.c.status == "approved")
            .order_by(node_agent_registrations.c.display_name, node_agent_registrations.c.node_uuid)
            .limit(1025)
        )
    ).all()
    if len(nodes) > 1024:
        raise HTTPException(409, "Too many Nodes for the TLS certificate registry")
    targets = []
    for node in nodes:
        if "xray.protobuf.binary" not in (node.capabilities or []):
            continue
        if not isinstance(node.config, dict):
            continue
        for inbound in node.config.get("inbounds", []):
            if not isinstance(inbound, dict):
                continue
            stream = inbound.get("streamSettings")
            if not isinstance(stream, dict) or stream.get("security") != "tls":
                continue
            tag = inbound.get("tag")
            if not isinstance(tag, str) or not tag:
                continue
            targets.append({
                "node_uuid": node.node_uuid,
                "node_name": node.display_name,
                "inbound_tag": tag,
                "core_id": node.source_core_id,
                "generation": node.generation,
                "runtime_status": node.runtime_status,
            })
    bindings = (
        await db.execute(select(
            agent_tls_bindings.c.node_uuid,
            agent_tls_bindings.c.inbound_tag,
            agent_tls_bindings.c.preset_id,
            tls_presets.c.name,
            tls_presets.c.revision,
        ).join(tls_presets, tls_presets.c.id == agent_tls_bindings.c.preset_id)
         .order_by(agent_tls_bindings.c.node_uuid, agent_tls_bindings.c.inbound_tag))
    ).all()
    return {
        "targets": targets,
        "bindings": [
            {"node_uuid": node_uuid, "inbound_tag": inbound_tag,
             "preset_id": preset_id, "preset_name": name, "revision": revision}
            for node_uuid, inbound_tag, preset_id, name, revision in bindings
        ],
    }


@node_registry_router.post("/tls-presets/{preset_id}/apply")
async def apply_agent_tls_preset(
    preset_id: UUID,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    """Queue a refresh on each approved autonomous Node bound to this preset.

    The response acknowledges enqueueing, not verified certificate delivery.
    No old Node RPC calls are made by this path.
    """
    await begin_immediate_if_sqlite(db)
    exists = await db.scalar(select(tls_presets.c.id).where(tls_presets.c.id == str(preset_id)))
    if exists is None:
        raise HTTPException(404, "TLS preset not found")
    rows = (
        await db.execute(
            select(agent_tls_bindings.c.node_uuid)
            .join(node_agent_registrations,
                  node_agent_registrations.c.node_uuid == agent_tls_bindings.c.node_uuid)
            .where(agent_tls_bindings.c.preset_id == str(preset_id),
                   node_agent_registrations.c.status == "approved")
            .distinct().order_by(agent_tls_bindings.c.node_uuid).limit(257)
        )
    ).scalars().all()
    if len(rows) > 256:
        raise HTTPException(409, "Too many Nodes are bound to one TLS preset")
    results = []
    for uuid in rows:
        queued = await queue_xray_refresh(db, uuid)
        results.append({"node_uuid": uuid, "status": "pending" if queued else "skipped"})
    await db.commit()
    return {"nodes": results}


@node_registry_router.get("/nodes/{node_uuid}/xray/usage")
async def read_node_xray_usage(
    node_uuid: UUID,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "read")),
):
    """Read-only StatsService counters; never authoritative product billing."""
    rows = (await db.execute(select(node_agent_xray_usage_cursors).where(
        node_agent_xray_usage_cursors.c.node_uuid == str(node_uuid))
        .order_by(node_agent_xray_usage_cursors.c.subscription_uuid)
        .limit(1025))).mappings().all()
    if len(rows) > 1024:
        raise HTTPException(409, "Too many per-subscription observations for this Node")
    from app.db.crud.settings import read_traffic_accounting
    return {
        "billing_authoritative": False,
        "billing_enabled": (await read_traffic_accounting(db)).enabled,
        "source": "xray-statsquery/private-wss",
        "samples": [
            {"subscription_uuid": row["subscription_uuid"],
             "total_uplink": str(row["total_uplink"]), "total_downlink": str(row["total_downlink"]),
             "epoch_started_at": row["epoch_started_at"], "observed_at": row["observed_at"]}
            for row in rows
        ],
    }


class ManagedInboundInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_generation: int = Field(ge=1)


@node_registry_router.get("/nodes/{node_uuid}/xray/managed-inbounds")
async def list_managed_xray_inbounds(
    node_uuid: UUID,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "read")),
):
    """Show explicit UUID-first subscription synchronization owners, not secrets."""
    return {"inbound_tags": await managed_inbound_tags(db, str(node_uuid))}


@node_registry_router.put("/nodes/{node_uuid}/xray/managed-inbounds/{inbound_tag}")
async def enable_managed_xray_inbound(
    node_uuid: UUID,
    inbound_tag: str,
    body: ManagedInboundInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "update_core")),
):
    """Opt a non-SOCKS, empty-client inbound into subscription admission."""
    await begin_immediate_if_sqlite(db)
    desired = await _mutable_xray(db, node_uuid, body.expected_generation)
    if not inbound_tag or len(inbound_tag) > 128:
        raise HTTPException(422, "Invalid managed Xray inbound tag")
    capabilities = await db.scalar(select(node_agent_registrations.c.capabilities).where(
        node_agent_registrations.c.node_uuid == str(node_uuid)))
    if "xray.protobuf.binary" not in (capabilities or []):
        raise HTTPException(409, "Node does not advertise Xray WSS control")
    from app.node_subscription_desired import _inbound_map

    try:
        inbound = _inbound_map(desired["config"]).get(inbound_tag)
    except ManagedSubscriptionError as exc:
        raise HTTPException(422, str(exc)) from exc
    if inbound is None or inbound.get("protocol") not in SUPPORTED_PROTOCOLS:
        raise HTTPException(422, "Subscription sync currently supports VLESS, VMess and Trojan inbounds")
    settings = inbound.get("settings")
    if not isinstance(settings, dict) or settings.get("clients") not in (None, []):
        raise HTTPException(409, "Clear manually managed clients before enabling subscription sync")
    if not await db.scalar(select(ProxyInbound.id).where(ProxyInbound.tag == inbound_tag)):
        raise HTTPException(409, "Register the inbound tag in the subscription Groups catalog first")
    tags = await managed_inbound_tags(db, str(node_uuid))
    if inbound_tag in tags:
        raise HTTPException(409, "Inbound already has managed subscription admission")
    if len(tags) >= MAX_MANAGED_INBOUNDS:
        raise HTTPException(409, "Too many managed Xray inbounds")
    await db.execute(insert(node_agent_xray_managed_inbounds).values(
        node_uuid=str(node_uuid), inbound_tag=inbound_tag, created_at=datetime.now(UTC)
    ))
    await db.execute(update(node_agent_xray_desired).where(
        node_agent_xray_desired.c.node_uuid == str(node_uuid)).values(
        generation=desired["generation"] + 1, action="reconfigure", runtime_status="pending",
        last_error=None, updated_at=datetime.now(UTC),
    ))
    await db.commit()
    return {"inbound_tag": inbound_tag, "generation": desired["generation"] + 1, "status": "pending"}


@node_registry_router.delete("/nodes/{node_uuid}/xray/managed-inbounds/{inbound_tag}")
async def disable_managed_xray_inbound(
    node_uuid: UUID,
    inbound_tag: str,
    expected_generation: int,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "update_core")),
):
    """Stop automatic admission and reapply the saved empty-client snapshot."""
    await begin_immediate_if_sqlite(db)
    desired = await _mutable_xray(db, node_uuid, expected_generation)
    deleted = await db.execute(delete(node_agent_xray_managed_inbounds).where(
        node_agent_xray_managed_inbounds.c.node_uuid == str(node_uuid),
        node_agent_xray_managed_inbounds.c.inbound_tag == inbound_tag,
    ))
    if deleted.rowcount != 1:
        raise HTTPException(404, "Managed Xray inbound binding not found")
    await db.execute(update(node_agent_xray_desired).where(
        node_agent_xray_desired.c.node_uuid == str(node_uuid)).values(
        generation=desired["generation"] + 1, action="reconfigure", runtime_status="pending",
        last_error=None, updated_at=datetime.now(UTC),
    ))
    await db.commit()
    return {"inbound_tag": inbound_tag, "generation": desired["generation"] + 1, "status": "pending"}


@node_registry_router.get("/nodes/{node_uuid}/xray/tls")
async def list_agent_tls_bindings(
    node_uuid: UUID,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "read")),
):
    rows = (
        await db.execute(
            select(
                agent_tls_bindings.c.inbound_tag,
                agent_tls_bindings.c.preset_id,
                tls_presets.c.name,
                tls_presets.c.revision,
                tls_presets.c.fingerprint_sha256,
                tls_presets.c.not_after,
            )
            .select_from(agent_tls_bindings.join(tls_presets, agent_tls_bindings.c.preset_id == tls_presets.c.id))
            .where(agent_tls_bindings.c.node_uuid == str(node_uuid))
        )
    ).all()
    return {
        "bindings": [
            dict(zip(("inbound_tag", "preset_id", "preset_name", "revision", "fingerprint_sha256", "not_after"), row))
            for row in rows
        ]
    }


@node_registry_router.put("/nodes/{node_uuid}/xray/tls/{inbound_tag}")
async def bind_agent_tls(
    node_uuid: UUID,
    inbound_tag: str,
    body: AgentTLSBindingInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    await begin_immediate_if_sqlite(db)
    desired = await _mutable_xray(db, node_uuid, body.expected_generation)
    if len(inbound_tag) > 256 or not xray_tls_inbound(desired["config"], inbound_tag):
        raise HTTPException(422, "Inbound must exist and use TLS")
    preset = await db.scalar(select(tls_presets.c.id).where(tls_presets.c.id == str(body.preset_id)))
    if not preset:
        raise HTTPException(404, "TLS preset not found")
    prior = await db.scalar(
        select(agent_tls_bindings.c.preset_id).where(
            agent_tls_bindings.c.node_uuid == str(node_uuid), agent_tls_bindings.c.inbound_tag == inbound_tag
        )
    )
    if prior:
        await db.execute(
            update(agent_tls_bindings)
            .where(agent_tls_bindings.c.node_uuid == str(node_uuid), agent_tls_bindings.c.inbound_tag == inbound_tag)
            .values(preset_id=str(body.preset_id))
        )
    else:
        await db.execute(
            insert(agent_tls_bindings).values(
                node_uuid=str(node_uuid), inbound_tag=inbound_tag, preset_id=str(body.preset_id)
            )
        )
    await queue_xray_refresh(db, str(node_uuid))
    await db.commit()
    return {
        "inbound_tag": inbound_tag,
        "preset_id": str(body.preset_id),
        "generation": desired["generation"] + 1,
        "status": "pending",
    }


@node_registry_router.delete("/nodes/{node_uuid}/xray/tls/{inbound_tag}")
async def unbind_agent_tls(
    node_uuid: UUID,
    inbound_tag: str,
    expected_generation: int,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    await begin_immediate_if_sqlite(db)
    desired = await _mutable_xray(db, node_uuid, expected_generation)
    deleted = await db.execute(
        delete(agent_tls_bindings).where(
            agent_tls_bindings.c.node_uuid == str(node_uuid), agent_tls_bindings.c.inbound_tag == inbound_tag
        )
    )
    if deleted.rowcount != 1:
        raise HTTPException(404, "Agent TLS binding not found")
    await queue_xray_refresh(db, str(node_uuid))
    await db.commit()
    return {"removed": inbound_tag, "generation": desired["generation"] + 1}


@node_registry_router.get("/nodes/{node_uuid}/xray/inbounds")
async def list_xray_inbounds(
    node_uuid: UUID,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "read")),
):
    """Return sanitized inbound account identities, never raw user secrets."""
    entry = (
        await db.execute(
            select(node_agent_xray_desired.c.config).where(node_agent_xray_desired.c.node_uuid == str(node_uuid))
        )
    ).scalar_one_or_none()
    if not isinstance(entry, dict):
        return {"inbounds": []}
    result = []
    for inbound in entry.get("inbounds", []):
        if not isinstance(inbound, dict):
            continue
        protocol = inbound.get("protocol")
        settings = inbound.get("settings") or {}
        users = settings.get("accounts" if protocol == "socks" else "clients", [])
        if not isinstance(users, list):
            users = []
        identities = [
            user.get("user" if protocol == "socks" else "email")
            or (user.get("id") if protocol in {"vless", "vmess"} else None)
            for user in users
            if isinstance(user, dict)
        ]
        result.append(
            {
                "tag": inbound.get("tag"),
                "protocol": protocol,
                "port": inbound.get("port"),
                "security": (inbound.get("streamSettings") or {}).get("security")
                if isinstance(inbound.get("streamSettings"), dict) else None,
                "user_count": len(users),
                "identities": [name for name in identities if isinstance(name, str)],
            }
        )
    return {"inbounds": result}


class XrayInboundSubscriptionsInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    users: list[dict[str, Any]] = Field(max_length=1024)
    expected_generation: int = Field(ge=1)


@node_registry_router.put("/nodes/{node_uuid}/xray/inbounds/{inbound_tag}/users")
async def sync_xray_inbound_users(
    node_uuid: UUID,
    inbound_tag: str,
    body: XrayInboundSubscriptionsInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "update_core")),
):
    """Replace one inbound's accounts, preserving the remaining Xray config.

    A single desired-state generation is queued. The Agent validates the
    entire resulting config and preserves the last running core on failure.
    """
    await begin_immediate_if_sqlite(db)
    node_status = await db.scalar(
        select(node_agent_registrations.c.status).where(node_agent_registrations.c.node_uuid == str(node_uuid))
    )
    if node_status != "approved":
        raise HTTPException(409, "Only approved Agents can synchronize Xray users")
    if inbound_tag in await managed_inbound_tags(db, str(node_uuid)):
        raise HTTPException(409, "This inbound is owned by automatic subscription synchronization")
    previous = (
        (await db.execute(select(node_agent_xray_desired).where(node_agent_xray_desired.c.node_uuid == str(node_uuid))))
        .mappings()
        .one_or_none()
    )
    if previous is None or not previous["config"]:
        raise HTTPException(409, "Xray must be deployed before synchronizing users")
    if previous["generation"] != body.expected_generation:
        raise HTTPException(409, "Stale Xray generation; reload status")
    if previous["runtime_status"] == "pending":
        raise HTTPException(409, "Previous Xray operation still pending")
    try:
        config = replace_inbound_users(previous["config"], inbound_tag, body.users)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    generation = int(previous["generation"]) + 1
    await db.execute(
        update(node_agent_xray_desired)
        .where(node_agent_xray_desired.c.node_uuid == str(node_uuid))
        .values(
            generation=generation,
            action="reconfigure",
            config=config,
            runtime_status="pending",
            last_error=None,
            updated_at=datetime.now(UTC),
        )
    )
    await db.commit()
    return {"generation": generation, "status": "pending", "inbound_tag": inbound_tag, "user_count": len(body.users)}


@node_registry_router.get("/nodes/{node_uuid}/xray")
async def get_desired_xray(
    node_uuid: UUID,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "read")),
):
    entry = (
        (await db.execute(select(node_agent_xray_desired).where(node_agent_xray_desired.c.node_uuid == str(node_uuid))))
        .mappings()
        .one_or_none()
    )
    if entry is None:
        return {"configured": False}
    return {
        "configured": True,
        "generation": entry["generation"],
        "action": entry["action"],
        "image_version": entry["image_version"],
        "region": entry["region"],
        "source_core_id": entry["source_core_id"],
        "applied_generation": entry["applied_generation"],
        "runtime_status": entry["runtime_status"],
        "last_error": entry["last_error"],
        "reported_at": entry["reported_at"],
    }


async def agent_xray_desired(
    node_uuid: UUID,
    x_node_secret: str = Header(),
    db: AsyncSession = Depends(get_db),
):
    await valid_agent(db, node_uuid, x_node_secret)
    entry = (
        (await db.execute(select(node_agent_xray_desired).where(node_agent_xray_desired.c.node_uuid == str(node_uuid))))
        .mappings()
        .one_or_none()
    )
    if entry is None:
        return {"configured": False}
    # Only an authenticated Agent receives the raw Xray config.
    return {
        "configured": True,
        "generation": entry["generation"],
        "action": entry["action"],
        "image_version": entry["image_version"],
        "config": await materialize_node_xray_config(db, str(node_uuid), entry),
        "region": entry["region"],
        "applied_generation": entry["applied_generation"],
        "tls_certificates": await agent_tls_material(db, str(node_uuid)),
    }


async def agent_xray_report(
    body: XrayReport,
    x_node_secret: str = Header(),
    db: AsyncSession = Depends(get_db),
):
    await valid_agent(db, body.node_uuid, x_node_secret)
    await begin_immediate_if_sqlite(db)
    entry = (
        (
            await db.execute(
                select(node_agent_xray_desired).where(node_agent_xray_desired.c.node_uuid == str(body.node_uuid))
            )
        )
        .mappings()
        .one_or_none()
    )
    if entry is None or entry["generation"] != body.generation:
        raise HTTPException(409, "Stale Xray desired generation")
    now = datetime.now(UTC)
    await db.execute(
        update(node_agent_xray_desired)
        .where(node_agent_xray_desired.c.node_uuid == str(body.node_uuid))
        .values(
            applied_generation=body.generation if body.status != "error" else entry["applied_generation"],
            runtime_status=body.status,
            last_error=body.error if body.status == "error" else None,
            reported_at=now,
        )
    )
    await db.commit()
    return {"accepted": True, "generation": body.generation}
