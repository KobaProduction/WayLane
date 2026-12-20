"""Render only confirmed, entitled BlazeCore endpoints through existing builders."""

from datetime import UTC, datetime, timedelta
from uuid import UUID

from pydantic import ValidationError
from sqlalchemy import and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.blazecore_control.domain.archive import ARCHIVE_CAPABILITY, ARCHIVE_PROVIDER
from app.blazecore_control.domain.release import BLAZE_RELEASE_PREFIXES, valid_managed_config
from app.blazecore_grants.domain import confirmed_grant
from app.blazecore_native_gate.adapters.document import BLAZE_NATIVE_CAPABILITY, decode_native_entries
from app.blazecore_profile.domain import BLAZE_PROFILE_CAPABILITY, PROFILE_PROTOCOLS, valid_host
from app.blazecore_usage.adapters import (
    BLAZE_ACCESS_CAPABILITY,
    blaze_credential_digest,
    exact_uint64,
)
from app.blazecore_xhttp.adapters import XHTTPPublication, decode_xhttp_publications, validate_xhttp_publications
from app.blazecore_xhttp.domain import client_options, xhttp_protocol
from app.db.models import (
    Admin,
    AdminRole,
    Group,
    Subscription,
    blazecore_saved_configs,
    node_agent_blazecore_desired,
    node_agent_blazecore_groups,
    node_agent_blazecore_profiles,
    node_agent_blazecore_usage,
    node_agent_registrations,
    subscriptions_groups_association,
)
from app.db.subscription_admission import subscription_admission_predicates
from app.db.tls import tls_presets
from app.models.subscription import SubscriptionInboundData, TCPTransportConfig, TLSConfig, XHTTPTransportConfig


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
    return confirmed_grant(
        row, subject, now, required=frozenset({BLAZE_ACCESS_CAPABILITY, BLAZE_PROFILE_CAPABILITY}),
        exact_counter=exact_uint64, digest=blaze_credential_digest,
    )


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


def xhttp_subscription_inbound(
    node_uuid: str,
    publication: XHTTPPublication,
    entry: dict,
) -> SubscriptionInboundData:
    protocol = xhttp_protocol(entry)
    options = client_options(protocol)
    transport = XHTTPTransportConfig(path=protocol["path"], host=publication.http_host, mode="packet-up", **options)
    return SubscriptionInboundData(
        remark=f"BlazeCore XHTTP {publication.name}",
        inbound_tag=f"blazecore-{node_uuid}-xhttp-{publication.name}",
        protocol="vless",
        address=publication.public_host,
        port=publication.public_port,
        network="xhttp",
        tls_config=TLSConfig(tls="tls", sni=publication.tls_sni),
        transport_config=transport,
        encryption=publication.client_encryption,
    )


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


def _approved_image_shape(column):
    return or_(*(
        and_(func.substr(column, 1, len(prefix)) == prefix, func.length(column) == len(prefix) + 64)
        for prefix in BLAZE_RELEASE_PREFIXES
    ))


def _managed_runtime_shape(desired):
    archive = and_(
        desired.c.image.is_(None),
        desired.c.config["provider"].as_string() == ARCHIVE_PROVIDER,
    )
    return or_(_approved_image_shape(desired.c.image), archive)


def _eligible_conditions(p, d, n, u, subject: UUID, now: datetime) -> tuple:
    return (
        ~select(blazecore_saved_configs.c.id).where(
            blazecore_saved_configs.c.id == p.c.source_config_id, blazecore_saved_configs.c.archived_at.is_not(None),
        ).exists(),
        Subscription.uuid == subject,
        Group.is_disabled.is_(False),
        *subscription_admission_predicates(now),
        n.c.status == "approved",
        n.c.last_seen_at >= now - timedelta(seconds=35),
        _managed_runtime_shape(d),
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


def _endpoint_projection(p, u, n, d, tls_valid):
    return select(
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
        d.c.image.label("runtime_image"),
        d.c.config.label("runtime_config"),
        tls_valid.label("tls_valid"),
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
    query = _endpoint_projection(p, u, n, d, tls_valid).select_from(_eligible_source(p, g, d, u, n))
    query = query.where(*_eligible_conditions(p, d, n, u, subject, now))
    return (await db.execute(query.order_by(p.c.node_uuid).limit(257))).mappings().all()


def _valid_endpoint_runtime(row) -> bool:
    if row["runtime_image"] is not None:
        return True
    return (ARCHIVE_CAPABILITY in (row["capabilities"] or [])
            and valid_managed_config(None, row["runtime_config"]))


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
        if not _valid_endpoint_runtime(row):
            continue
        grant = _confirmed_grant(row, subject, now)
        if grant is None:
            continue
        endpoints.extend(_direct_endpoints(row, row["node_uuid"], grant))
        endpoints.extend(_native_xhttp_endpoints(row, row["node_uuid"], grant))
    return endpoints
