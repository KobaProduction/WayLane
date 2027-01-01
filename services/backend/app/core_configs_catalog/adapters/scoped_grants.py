"""Project membership from the currently applied profile, fenced by listener and epoch."""

from collections import defaultdict

from sqlalchemy import select

from app.blazecore_grants.domain import GrantCandidate, checked_grant_projection
from app.blazecore_native_gate.domain.validation import managed_reality_leaf
from app.core_configs_catalog.adapters.document import modern_entries
from app.core_configs_catalog.domain import editable_managed_xhttp
from app.db.inbound_admission import admitted_subscription_pairs
from app.db.models import ProxyInbound, Subscription

TAGGED_CAPABILITY = "blazecore.inbound-access.v1"
MANAGED_PATH_CAPABILITY = "blazecore.managed-path.v1"
_NODE_09_REALITY_XHTTP = "blazecore.reality-xhttp-access.v1"
MAX_BINDINGS = 4096


def scoped_vless_listener(entry: dict) -> bool:
    return editable_managed_xhttp(entry) or managed_reality_leaf(entry) is not None


def managed_tags(ciphertext: str | None) -> set[str]:
    try:
        entries = modern_entries(ciphertext)
        return {entry["name"] for entry in entries if scoped_vless_listener(entry)}
    except (ValueError, KeyError, TypeError):
        return set()


def requires_scopes(profile) -> bool:
    # A saved document must never inherit an old node-wide group on decode failure.
    if not profile or not profile.get("source_config_id"):
        return False
    try:
        entries = modern_entries(profile.get("encrypted_native_config"))
        return any(scoped_vless_listener(entry) for entry in entries)
    except (ValueError, KeyError, TypeError, AttributeError):
        return True


def supports_reality_xhttp(request: dict, capabilities: set[str]) -> bool:
    listeners = request["document"].get("inbounds", {})
    if TAGGED_CAPABILITY in capabilities and capabilities.intersection({MANAGED_PATH_CAPABILITY, _NODE_09_REALITY_XHTTP}):
        return True
    return not any(managed_reality_leaf(item, via_xhttp=True) is not None for item in listeners.values())


def scoped_request(request: dict) -> bool:
    listeners = request["document"].get("inbounds", {})
    return any(scoped_vless_listener(item) for item in listeners.values())


def _eligible(tags, now):
    pairs = admitted_subscription_pairs(now).where(ProxyInbound.tag.in_(tags)).distinct().subquery()
    return (
        select(pairs.c.inbound_tag, Subscription.uuid, Subscription.proxy_settings, Subscription._expire)
        .join(Subscription, Subscription.uuid == pairs.c.subscription_uuid)
        .order_by(pairs.c.inbound_tag, Subscription.uuid).limit(MAX_BINDINGS + 1)
    )


async def scoped_grants(db, profile, scopes, now) -> dict[str, list[dict]]:
    # Never trust a node-reported listener name as authority to read a different group's UUIDs.
    denied = {tag: [] for tag in scopes}
    if not scopes or not profile or profile["ports"] or not profile["source_config_id"]:
        return denied
    tags = managed_tags(profile["encrypted_native_config"])
    if tags != set(scopes):
        return denied
    rows = (await db.execute(_eligible(tags, now))).all()
    if len(rows) > MAX_BINDINGS:
        return denied
    grouped = defaultdict(list)
    for tag, subject, settings, expire in rows:
        grouped[tag].append(GrantCandidate(subject, settings, expire))
    projections = {tag: checked_grant_projection(grouped[tag], now, {"vless"}) for tag in tags}
    if any(not result.complete for result in projections.values()):
        return denied
    return {tag: result.grants for tag, result in projections.items()}
