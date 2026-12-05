"""Render only confirmed, entitled BlazeCore endpoints through existing builders."""

from datetime import UTC, datetime, timedelta
from uuid import UUID
import re

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import (
    Admin, AdminRole, Group, Subscription,
    node_agent_blazecore_desired, node_agent_blazecore_groups,
    node_agent_blazecore_profiles, node_agent_blazecore_usage,
    node_agent_registrations, subscriptions_groups_association,
)
from app.db.tls import tls_presets
from app.models.subscription import SubscriptionInboundData, TLSConfig, TCPTransportConfig
from app.node_blazecore_contract import BLAZE_STABLE_IMAGE
from app.node_blazecore_profile import PROFILE_PROTOCOLS, BLAZE_PROFILE_CAPABILITY, valid_host
from app.node_blazecore_access import BLAZE_ACCESS_CAPABILITY, exact_uint64, blaze_credentials, blaze_credential_digest
from app.node_subscription_desired import subscription_admission_predicates


def _credential(protocol: str, subject: UUID, settings: dict) -> dict | None:
    try:
        # The private VLESS credential is the base grant identity.
        base = UUID(str(settings["vless"]["id"]))
        if base.version != 4 or base == subject:
            return None
        if protocol == "trojan":
            password = settings["trojan"]["password"]
            if not isinstance(password, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", password) or password == str(subject):
                return None
            return {"password": password}
        value = UUID(str(settings[protocol]["id"]))
        if value.version == 4 and value != subject:
            return {"id": str(value), **({"alterId": 0} if protocol == "vmess" else {})}
    except (ValueError, KeyError, TypeError, AttributeError):
        return None
    return None


async def confirmed_blazecore_endpoints(db: AsyncSession, subject: UUID) -> list[tuple[SubscriptionInboundData, dict]]:
    """DB authority for admission, applied profile and recently observed lease.

    A generated link is not a new grant. Native lease expiration remains the
    final enforcement boundary even if a subscription response is cached.
    """
    now = datetime.now(UTC)
    if subject.version != 4:
        return []
    p, g, d, u, n = (node_agent_blazecore_profiles, node_agent_blazecore_groups,
                     node_agent_blazecore_desired, node_agent_blazecore_usage,
                     node_agent_registrations)
    rows = (await db.execute(
        select(p.c.node_uuid, p.c.host, p.c.ports, u.c.lease_expires_at,
               Subscription.proxy_settings, n.c.capabilities, u.c.confirmed_credential_digest)
        .select_from(p.join(g, (p.c.node_uuid == g.c.node_uuid) & (p.c.generation == g.c.generation))
                     .join(d, p.c.node_uuid == d.c.node_uuid)
                     .join(n, p.c.node_uuid == n.c.node_uuid)
                     .join(Group, Group.id == g.c.group_id)
                     .join(subscriptions_groups_association,
                           subscriptions_groups_association.c.groups_id == Group.id)
                     .join(Subscription, Subscription.uuid == subscriptions_groups_association.c.subscription_uuid)
                     .join(u, (u.c.node_uuid == p.c.node_uuid) & (u.c.epoch == p.c.epoch)
                           & (u.c.generation == p.c.generation) & (u.c.subscription_uuid == Subscription.uuid))
                     .join(tls_presets, tls_presets.c.id == p.c.preset_id))
        .outerjoin(Admin, Admin.id == Subscription.admin_id)
        .outerjoin(AdminRole, AdminRole.id == Admin.role_id)
        .where(Subscription.uuid == subject, Group.is_disabled.is_(False),
               *subscription_admission_predicates(now),
               n.c.status == "approved", n.c.last_seen_at >= now - timedelta(seconds=35),
               d.c.image == BLAZE_STABLE_IMAGE, d.c.action == "deploy", d.c.runtime_status == "running",
               d.c.generation == p.c.generation, d.c.applied_generation == d.c.generation,
               p.c.status == "applied", p.c.revision == p.c.applied_revision,
               tls_presets.c.revision == p.c.certificate_revision, tls_presets.c.not_after > now,
               u.c.lease_observed_at >= now - timedelta(seconds=35),
               u.c.confirmed_profile_revision == p.c.applied_revision,
               u.c.lease_expires_at.is_not(None))
        .order_by(p.c.node_uuid).limit(257)
    )).all()
    if len(rows) > 256:
        return []
    endpoints = []
    for node_uuid, host, ports, lease, settings, caps, confirmed_digest in rows:
        try:
            if (not host or not valid_host(host) or not isinstance(ports, dict)
                    or not {BLAZE_ACCESS_CAPABILITY, BLAZE_PROFILE_CAPABILITY} <= set(caps or [])
                    or int(exact_uint64(lease)) <= int(now.timestamp())):
                continue
        except (ValueError, TypeError):
            continue
        grant = blaze_credentials(subject, settings, set(ports))
        if grant is None or not confirmed_digest or blaze_credential_digest(grant) != confirmed_digest:
            continue
        for protocol in PROFILE_PROTOCOLS:
            port = ports.get(protocol)
            if isinstance(port, bool) or not isinstance(port, int) or not 1024 <= port <= 65535:
                continue
            credential = _credential(protocol, subject, settings)
            if credential is None:
                continue
            inbound = SubscriptionInboundData(
                remark=f"BlazeCore {protocol.upper()} {host}:{port}",
                inbound_tag=f"blazecore-{node_uuid}-{protocol}",
                protocol=protocol, address=host, port=port, network="tcp",
                tls_config=TLSConfig(tls="tls", sni=host, allowinsecure=False),
                transport_config=TCPTransportConfig(), encryption="none", inbound_flow="",
            )
            endpoints.append((inbound, credential))
    return endpoints
