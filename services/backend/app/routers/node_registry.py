"""Optional WayLane Node Agent enrollment. No production core/host changes are made."""

import base64
import hashlib
import re
import secrets
from datetime import UTC, datetime
from ipaddress import IPv4Address, IPv6Address, ip_address, ip_network
from typing import Any, Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, Header, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.wireguard import WireGuardConfig
from app.db.base import get_db
from app.db.models import node_agent_operations, node_agent_registrations
from app.models.admin import AdminDetails
from app.node_awg_contract import validate_peer_endpoint
from app.node_blazecore_contract import BLAZE_MAX_GENERATION, BlazeDesiredInput
from app.node_blazecore_native import (
    BlazeNativeEditorInput,
    read_native_editor,
    set_native_editor,
)
from app.node_blazecore_profile import BlazeProfileInput
from app.node_image_repositories import valid_pinned_image
from app.node_operations import NodeOperationInput
from app.node_registry_settings import RegistryDefault, RegistryDelete, RegistryUpdate
from app.node_shared_ghcr import SharedGHCRWrite, clear_shared_ghcr, save_shared_ghcr, shared_ghcr_metadata
from app.utils import responses
from app.utils.crypto import validate_wireguard_key

from .authentication import require_permission
from .node_awg_http import awg_change, awg_control
from .node_blazecore_http import blaze_control, desired_change, profile_change
from .node_enrollment_http import registry
from .node_lifecycle_http import (
    NodeOperationAccepted,
    NodeOperationIdle,
    NodeOperationInvalid,
    NodeOperationInvalidFields,
    NodeOperationView,
    queue_node_operation,
)
from .node_observability_http import reports
from .node_oci_settings_http import (
    delete_node_registry,
    public_registry_list,
    save_node_registry,
    select_default_registry,
)
from .node_xray_http import agent_report, desired_change as xray_desired_change, editor_deploy, xray_agent, xray_control
from .node_xray_resources_http import tls_binding, xray_certificates, xray_resources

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


@node_registry_router.post("/classic", status_code=201, dependencies=[Depends(responses.prevent_credential_caching)])
async def create_classic_node(
    db: AsyncSession = Depends(get_db), _: AdminDetails = Depends(require_permission("nodes", "create"))
):
    """Provision a Classic Node; its real hostname arrives via authenticated telemetry."""
    node = str(uuid4())
    token = f"wl_node_{node}_" + secrets.token_urlsafe(32)
    with registry(db) as route:
        return await route.create_classic(node, token)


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


@node_registry_router.post(
    "/discovery-tokens", status_code=201, dependencies=[Depends(responses.prevent_credential_caching)],
)
async def create_invitation(
    body: InvitationInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "create")),
):
    with registry(db) as route:
        return await route.create_invite(body.label, body.lifetime_hours, body.auto_approve)


@node_registry_router.get("/discovery-tokens")
async def list_invitations(
    db: AsyncSession = Depends(get_db), _: AdminDetails = Depends(require_permission("nodes", "read"))
):
    with registry(db) as route:
        return await route.list_invites()


@node_registry_router.patch("/discovery-tokens/{invitation_id}")
async def update_invitation(
    invitation_id: int, body: InvitationSettings,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "update")),
):
    """Manage enrollment policy without ever exposing the invitation secret."""
    with registry(db) as route:
        return await route.patch_invite(invitation_id, body.label, body.auto_approve, body.enabled, body.lifetime_hours)


@node_registry_router.post(
    "/discovery-tokens/{invitation_id}/rotate", dependencies=[Depends(responses.prevent_credential_caching)],
)
async def rotate_invitation(
    invitation_id: int, body: InvitationRotate,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "update")),
):
    """Replace a Discovery secret, preserving enrollment identity and policy."""
    with registry(db) as route:
        return await route.rotate(invitation_id, body.lifetime_hours)


@node_registry_router.post("/discovery-tokens/{invitation_id}/revoke")
async def revoke_invitation(
    invitation_id: int,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "update")),
):
    with registry(db) as route:
        return await route.revoke_invite(invitation_id)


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
    with registry(db) as route:
        return await route.list_nodes()


@node_registry_router.get("/nodes/{node_uuid}/registries")
async def list_node_registries(
    node_uuid: UUID, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "read")),
):
    return await public_registry_list(db, node_uuid)


@node_registry_router.put("/nodes/{node_uuid}/registries")
async def update_node_registry(
    node_uuid: UUID, body: RegistryUpdate, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "update")),
):
    return await save_node_registry(db, node_uuid, body)


@node_registry_router.put("/nodes/{node_uuid}/registries/default")
async def set_default_node_registry(
    node_uuid: UUID, body: RegistryDefault, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "update")),
):
    return await select_default_registry(db, node_uuid, body)


@node_registry_router.delete("/nodes/{node_uuid}/registries")
async def remove_node_registry(
    node_uuid: UUID, body: RegistryDelete, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "update")),
):
    return await delete_node_registry(db, node_uuid, body)


@node_registry_router.get(
    "/nodes/{node_uuid}/operation", response_model=NodeOperationIdle | NodeOperationView,
    responses={
        404: {"model": responses.HTTPException, "description": "Node not registered"},
        422: {"model": NodeOperationInvalidFields, "description": "Invalid request data"},
    },
)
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


@node_registry_router.post(
    "/nodes/{node_uuid}/operation", status_code=202, response_model=NodeOperationAccepted,
    responses={
        409: {"model": responses.HTTPException, "description": "Node state or generation does not allow the operation"},
        422: {"model": NodeOperationInvalid, "description": "Invalid operation or request data"},
    },
)
async def trigger_node_lifecycle_operation(
    node_uuid: UUID,
    body: NodeOperationInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "update")),
):
    """Explicit operation generation; no host Docker or Agent reinstall."""
    return await queue_node_operation(db, node_uuid, body)


@node_registry_router.get("/cores/{core_id}/assignments")
async def core_node_assignments(
    core_id: int,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "read")),
    __: AdminDetails = Depends(require_permission("cores", "read")),
):
    """Sanitized Xray Core assignments, not an outbound latency measurement."""
    with reports(db) as query:
        return await query.assignments(core_id)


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
    with reports(db) as query:
        return await query.events(str(node_uuid), limit)


@node_registry_router.get("/analytics/summary")
async def autonomous_nodes_summary(
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "stats")),
):
    """UUID-first Node telemetry; cumulative bytes are not link throughput."""
    with reports(db) as query:
        return await query.summary()


@node_registry_router.get("/analytics/usage/hours")
async def autonomous_xray_usage_hours(
    node_uuid: UUID | None = None,
    subscription_uuid: UUID | None = None,
    days: int = 30,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "stats")),
):
    """Bounded per-Node and per-Subscription Xray history, not live link speed."""
    with reports(db) as query:
        return await query.hours(str(node_uuid) if node_uuid is not None else None, subscription_uuid, days)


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
    with registry(db) as route:
        return await route.rename(str(node_uuid), body.display_name)


@node_registry_router.post("/nodes/{node_uuid}/approve")
async def approve(
    node_uuid: UUID,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "update")),
):
    with registry(db) as route:
        return await route.approve(str(node_uuid))


@node_registry_router.post("/nodes/{node_uuid}/revoke")
async def revoke(
    node_uuid: UUID,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "update")),
):
    with registry(db) as route:
        return await route.revoke(str(node_uuid))


@node_control_router.post("/enroll", status_code=201)
async def enroll(
    body: Enrollment, request: Request, x_discovery_token: str = Header(), db: AsyncSession = Depends(get_db)
):
    with registry(db) as route:
        return await route.enroll(x_discovery_token, str(body.node_uuid), body.node_secret,
                                  body.display_name, body.node_version, observed_ip(request))


@node_control_router.post("/heartbeat")
async def heartbeat(
    body: Heartbeat, request: Request, x_node_secret: str = Header(), db: AsyncSession = Depends(get_db)
):
    metrics = body.machine_metrics.model_dump() if body.machine_metrics is not None else None
    with registry(db) as route:
        return await route.heartbeat(str(body.node_uuid), x_node_secret, body.node_version,
                                     body.capabilities, observed_ip(request), metrics,
                                     body.reported_ipv4, body.reported_ipv6)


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
    with registry(db) as route:
        return await route.authenticated(str(node_uuid), agent_secret, approved_only=True)


def _validate_editor_xray(version, public_configuration):
    return XrayDesiredInput(action="deploy", image_version=version, config=public_configuration).image_version


@node_registry_router.put("/nodes/{node_uuid}/xray")
async def set_desired_xray(
    node_uuid: UUID,
    body: XrayDesiredInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "update_core")),
):
    with xray_control(db, _validate_editor_xray) as control:
        return await control.change(xray_desired_change(node_uuid, body))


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
    with xray_control(db, _validate_editor_xray) as control:
        return await control.deploy(editor_deploy(node_uuid, body))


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
    with awg_control(db) as service:
        return await service.status(str(node_uuid))


@node_registry_router.put("/nodes/{node_uuid}/awg")
async def set_desired_awg(
    node_uuid: UUID, body: AWGDesiredInput, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "update_core")),
):
    """Capability-gated AWG desired generation independent from Xray.

    Until a Node has explicitly been enabled/accepted for AWG and advertises
    awg.protobuf.binary, the API always rejects mutations with 409.
    """
    with awg_control(db) as service:
        return await service.change(awg_change(node_uuid, body))


@node_registry_router.get("/nodes/{node_uuid}/blazecore")
async def get_desired_blazecore(
    node_uuid: UUID, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "read")),
):
    with blaze_control(db) as state:
        return await state.get_desired(str(node_uuid))


@node_registry_router.put("/nodes/{node_uuid}/blazecore")
async def set_desired_blazecore(
    node_uuid: UUID, body: BlazeDesiredInput, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "update_core")),
):
    """Queue only the fixed private SOCKS pilot; never public admission."""
    with blaze_control(db) as state:
        return await state.change_desired(desired_change(node_uuid, body))


@node_registry_router.get("/nodes/{node_uuid}/blazecore/profile")
async def get_blazecore_profile(
    node_uuid: UUID, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "read")),
):
    with blaze_control(db) as state:
        return await state.get_profile(str(node_uuid))


@node_registry_router.put("/nodes/{node_uuid}/blazecore/profile")
async def set_blazecore_profile(
    node_uuid: UUID, body: BlazeProfileInput, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "update_core")),
    _tls_admin: AdminDetails = Depends(require_permission("cores", "update")),
):
    with blaze_control(db) as state:
        return await state.change_profile(profile_change(node_uuid, body))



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
    with blaze_control(db) as state:
        return await state.get_access(str(node_uuid))


@node_registry_router.put("/nodes/{node_uuid}/blazecore/access")
async def set_blazecore_access(
    node_uuid: UUID, body: BlazeGroupInput, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "update_core")),
):
    """Explicit pilot opt-in; use committed group membership, never manual grants."""
    with blaze_control(db) as state:
        return await state.set_access(str(node_uuid), body.expected_generation, body.group_id)


@node_registry_router.get("/nodes/{node_uuid}/blazecore/usage")
async def get_blazecore_usage(
    node_uuid: UUID, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "read")),
    limit: int = 100, offset: int = 0,
):
    with reports(db) as query:
        return await query.blaze(str(node_uuid), limit, offset)



class EditorRoutingInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    core_id: int = Field(gt=0)
    expected_generation: int = Field(ge=1)


class AgentTLSBindingInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    preset_id: UUID
    expected_generation: int = Field(ge=1)


@node_registry_router.put("/nodes/{node_uuid}/xray/routing/from-core")
async def sync_editor_routing(
    node_uuid: UUID,
    body: EditorRoutingInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "update_core")),
):
    """Reuse saved Xray Core Editor routing, including balancers/rules."""
    with xray_resources(db) as service:
        return await service.set_routing(str(node_uuid), body.expected_generation, body.core_id)


@node_registry_router.get("/tls-presets/targets")
async def list_agent_tls_targets(
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "read")),
):
    """Offer only UUID-first approved Node TLS inbounds to certificate UI.

    The raw Xray desired JSON contains client credentials and is never returned.
    """
    with xray_certificates(db) as service:
        return await service.targets()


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
    with xray_certificates(db) as service:
        return await service.apply(str(preset_id))


@node_registry_router.get("/nodes/{node_uuid}/xray/usage")
async def read_node_xray_usage(
    node_uuid: UUID,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "read")),
):
    """Read-only StatsService counters; never authoritative product billing."""
    with reports(db) as query:
        return await query.xray(str(node_uuid))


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
    with xray_resources(db) as service:
        return await service.managed(str(node_uuid))


@node_registry_router.put("/nodes/{node_uuid}/xray/managed-inbounds/{inbound_tag}")
async def enable_managed_xray_inbound(
    node_uuid: UUID,
    inbound_tag: str,
    body: ManagedInboundInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "update_core")),
):
    """Opt a non-SOCKS, empty-client inbound into subscription admission."""
    with xray_resources(db) as service:
        return await service.enable(str(node_uuid), inbound_tag, body.expected_generation)


@node_registry_router.delete("/nodes/{node_uuid}/xray/managed-inbounds/{inbound_tag}")
async def disable_managed_xray_inbound(
    node_uuid: UUID,
    inbound_tag: str,
    expected_generation: int,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "update_core")),
):
    """Stop automatic admission and reapply the saved empty-client snapshot."""
    with xray_resources(db) as service:
        return await service.disable(str(node_uuid), inbound_tag, expected_generation)


@node_registry_router.get("/nodes/{node_uuid}/xray/tls")
async def list_agent_tls_bindings(
    node_uuid: UUID,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "read")),
):
    with xray_certificates(db) as service:
        return await service.for_node(str(node_uuid))


@node_registry_router.put("/nodes/{node_uuid}/xray/tls/{inbound_tag}")
async def bind_agent_tls(
    node_uuid: UUID,
    inbound_tag: str,
    body: AgentTLSBindingInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    with xray_certificates(db) as service:
        return await service.bind(tls_binding(node_uuid, inbound_tag, body))


@node_registry_router.delete("/nodes/{node_uuid}/xray/tls/{inbound_tag}")
async def unbind_agent_tls(
    node_uuid: UUID,
    inbound_tag: str,
    expected_generation: int,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    with xray_certificates(db) as service:
        return await service.unbind(str(node_uuid), inbound_tag, expected_generation)


@node_registry_router.get("/nodes/{node_uuid}/xray/inbounds")
async def list_xray_inbounds(
    node_uuid: UUID,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "read")),
):
    """Return sanitized inbound account identities, never raw user secrets."""
    with xray_resources(db) as service:
        return await service.inbounds(str(node_uuid))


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
    with xray_resources(db) as service:
        return await service.set_users(str(node_uuid), inbound_tag, body.expected_generation, body.users)


@node_registry_router.get("/nodes/{node_uuid}/xray")
async def get_desired_xray(
    node_uuid: UUID,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "read")),
):
    with xray_control(db, _validate_editor_xray) as control:
        return await control.status(str(node_uuid))


async def agent_xray_desired(
    node_uuid: UUID,
    x_node_secret: str = Header(),
    db: AsyncSession = Depends(get_db),
):
    await valid_agent(db, node_uuid, x_node_secret)
    with xray_agent(db) as service:
        return await service.desired(str(node_uuid))


async def agent_xray_report(
    body: XrayReport,
    x_node_secret: str = Header(),
    db: AsyncSession = Depends(get_db),
):
    await valid_agent(db, body.node_uuid, x_node_secret)
    with xray_agent(db) as service:
        return await service.report(agent_report(body))
