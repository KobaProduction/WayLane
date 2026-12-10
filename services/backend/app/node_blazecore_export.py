"""Render only confirmed, entitled BlazeCore endpoints through existing builders."""

from datetime import UTC, datetime, timedelta
from uuid import UUID

from pydantic import ValidationError
from sqlalchemy import and_, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import (
    Admin,
    AdminRole,
    Group,
    Subscription,
    node_agent_blazecore_desired,
    node_agent_blazecore_groups,
    node_agent_blazecore_profiles,
    node_agent_blazecore_usage,
    node_agent_registrations,
    subscriptions_groups_association,
)
from app.db.tls import tls_presets
from app.models.subscription import SubscriptionInboundData, TCPTransportConfig, TLSConfig
from app.node_blazecore_access import (
    BLAZE_ACCESS_CAPABILITY,
    blaze_credential_digest,
    blaze_credentials,
    exact_uint64,
)
from app.node_blazecore_contract import blaze_image_prefix
from app.node_blazecore_native import BLAZE_NATIVE_CAPABILITY, decode_native_entries
from app.node_blazecore_profile import BLAZE_PROFILE_CAPABILITY, PROFILE_PROTOCOLS, valid_host
from app.node_blazecore_xhttp_publication import (
    decode_xhttp_publications,
    validate_xhttp_publications,
    xhttp_subscription_inbound,
)
from app.node_subscription_desired import subscription_admission_predicates
from app.subscription.entitlements import dev_unpaid_access_enabled


def _credential(protocol: str, grant: dict) -> dict | None:
    if protocol == "vless":
        return {"id": grant["credential_uuid"]}
    for item in grant.get("credentials", []):
        if item["protocol"] == protocol == "vmess":
            return {"id": item["uuid"], "alterId": 0}
        if item["protocol"] == protocol == "trojan":
            return {"password": item["password"]}
    return None


def _confirmed_grant(row: dict, subject: UUID, now: datetime) -> dict | None:
    capabilities = set(row["capabilities"] or [])
    if not {BLAZE_ACCESS_CAPABILITY, BLAZE_PROFILE_CAPABILITY} <= capabilities:
        return None
    try:
        if int(exact_uint64(row["lease_expires_at"])) <= int(now.timestamp()):
            return None
    except ValueError, TypeError:
        return None
    grant = blaze_credentials(subject, row["proxy_settings"], set(row["ports"] or {}))
    if grant is None or blaze_credential_digest(grant) != row["confirmed_credential_digest"]:
        return None
    return grant


def _managed_tls_inbound(row: dict, node_uuid: str, protocol: str, port: int) -> SubscriptionInboundData:
    return SubscriptionInboundData(
        remark=f"BlazeCore {protocol.upper()} {row['host']}:{port}",
        inbound_tag=f"blazecore-{node_uuid}-{protocol}",
        protocol=protocol,
        address=row["host"],
        port=port,
        network="tcp",
        tls_config=TLSConfig(tls="tls", sni=row["host"], allowinsecure=False),
        transport_config=TCPTransportConfig(),
        encryption="none",
        inbound_flow="",
    )


def _direct_endpoints(row: dict, node_uuid: str, grant: dict) -> list:
    if not row["tls_valid"] or not row["host"] or not valid_host(row["host"]):
        return []
    result = []
    for protocol in PROFILE_PROTOCOLS:
        port = (row["ports"] or {}).get(protocol)
        if isinstance(port, bool) or not isinstance(port, int) or not 1024 <= port <= 65535:
            continue
        credentials = _credential(protocol, grant)
        if credentials is not None:
            result.append((_managed_tls_inbound(row, node_uuid, protocol, port), credentials))
    return result


def _accepted_publications(row: dict) -> tuple[list, list] | None:
    if (
        BLAZE_NATIVE_CAPABILITY not in (row["capabilities"] or [])
        or row["xhttp_publications_revision"] != row["revision"]
        or not row["encrypted_native_config"]
        or not row["encrypted_xhttp_publications"]
    ):
        return None
    try:
        entries = decode_native_entries(row["encrypted_native_config"])
        publications = decode_xhttp_publications(row["encrypted_xhttp_publications"])
        validate_xhttp_publications(entries, publications)
        return entries, publications
    except ValueError:
        return None


def _native_xhttp_endpoints(row: dict, node_uuid: str, grant: dict) -> list:
    accepted = _accepted_publications(row)
    if accepted is None:
        return []
    entries, publications = accepted
    native = {item["name"]: item for item in entries if "name" in item}
    result = []
    for publication in publications:
        if publication.enabled:
            try:
                inbound = xhttp_subscription_inbound(node_uuid, publication, native[publication.name])
            except ValueError, KeyError, TypeError, ValidationError:
                return []  # Never emit a partially invalid public mapping.
            result.append((inbound, {"id": grant["credential_uuid"]}))
    return result


def _eligible_source(p, g, d, u, n):
    return (
        p.join(g, (p.c.node_uuid == g.c.node_uuid) & (p.c.generation == g.c.generation))
        .join(d, p.c.node_uuid == d.c.node_uuid)
        .join(n, p.c.node_uuid == n.c.node_uuid)
        .join(Group, Group.id == g.c.group_id)
        .join(subscriptions_groups_association, subscriptions_groups_association.c.groups_id == Group.id)
        .join(Subscription, Subscription.uuid == subscriptions_groups_association.c.subscription_uuid)
        .join(
            u,
            (u.c.node_uuid == p.c.node_uuid)
            & (u.c.epoch == p.c.epoch)
            & (u.c.generation == p.c.generation)
            & (u.c.subscription_uuid == Subscription.uuid),
        )
        .outerjoin(tls_presets, tls_presets.c.id == p.c.preset_id)
        .outerjoin(Admin, Admin.id == Subscription.admin_id)
        .outerjoin(AdminRole, AdminRole.id == Admin.role_id)
    )


def _eligible_conditions(p, d, n, u, subject: UUID, now: datetime) -> tuple:
    return (
        Subscription.uuid == subject,
        Group.is_disabled.is_(False),
        *subscription_admission_predicates(now, allow_dev_unpaid=dev_unpaid_access_enabled()),
        n.c.status == "approved",
        n.c.last_seen_at >= now - timedelta(seconds=35),
        d.c.image.like(blaze_image_prefix() + "%"),
        func.length(d.c.image) == len(blaze_image_prefix()) + 64,
        d.c.action == "deploy",
        d.c.runtime_status == "running",
        d.c.generation == p.c.generation,
        d.c.applied_generation == d.c.generation,
        p.c.status == "applied",
        p.c.revision == p.c.applied_revision,
        u.c.lease_observed_at >= now - timedelta(seconds=35),
        u.c.confirmed_profile_revision == p.c.applied_revision,
        u.c.lease_expires_at.is_not(None),
    )


async def _eligible_rows(db: AsyncSession, subject: UUID, now: datetime) -> list:
    p, g, d, u, n = (
        node_agent_blazecore_profiles,
        node_agent_blazecore_groups,
        node_agent_blazecore_desired,
        node_agent_blazecore_usage,
        node_agent_registrations,
    )
    tls_valid = and_(tls_presets.c.revision == p.c.certificate_revision, tls_presets.c.not_after > now)
    query = select(
        p.c.node_uuid,
        p.c.revision,
        p.c.host,
        p.c.ports,
        p.c.encrypted_native_config,
        p.c.encrypted_xhttp_publications,
        p.c.xhttp_publications_revision,
        u.c.lease_expires_at,
        Subscription.proxy_settings,
        n.c.capabilities,
        u.c.confirmed_credential_digest,
        tls_valid.label("tls_valid"),
    ).select_from(_eligible_source(p, g, d, u, n))
    query = query.where(*_eligible_conditions(p, d, n, u, subject, now))
    return (await db.execute(query.order_by(p.c.node_uuid).limit(257))).mappings().all()


async def confirmed_blazecore_endpoints(
    db: AsyncSession,
    subject: UUID,
) -> list[tuple[SubscriptionInboundData, dict]]:
    """Never export private binds, pending profile revisions or unacknowledged leases."""
    if subject.version != 4:
        return []
    now = datetime.now(UTC)
    rows = await _eligible_rows(db, subject, now)
    if len(rows) > 256:
        return []
    endpoints = []
    for row in rows:
        grant = _confirmed_grant(row, subject, now)
        if grant is None:
            continue
        endpoints.extend(_direct_endpoints(row, row["node_uuid"], grant))
        endpoints.extend(_native_xhttp_endpoints(row, row["node_uuid"], grant))
    return endpoints
