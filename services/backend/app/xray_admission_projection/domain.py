"""Project current opt-in Xray credentials into a private, bounded in-memory copy."""

import copy
import json
import uuid
from dataclasses import dataclass, field

SUPPORTED_PROTOCOLS = frozenset({"vless", "vmess", "trojan"})
MAX_MANAGED_INBOUNDS = 16
MAX_USERS_PER_INBOUND = 1024
MAX_XRAY_PAYLOAD_BYTES = 512_000


class ManagedSubscriptionError(ValueError):
    """Invalid or unsafe autonomous Node subscription admission."""


def _inbound_map(config: dict) -> dict[str, dict]:
    if not isinstance(config, dict) or not isinstance(config.get("inbounds"), list):
        raise ManagedSubscriptionError("Xray configuration must contain an inbound list")
    found: dict[str, dict] = {}
    for inbound in config["inbounds"]:
        if not isinstance(inbound, dict):
            continue
        tag = inbound.get("tag")
        if not isinstance(tag, str) or not tag:
            continue
        if tag in found:
            raise ManagedSubscriptionError("Duplicate Xray inbound tag")
        found[tag] = inbound
    return found


def validate_managed_inbound_baseline(config: dict, tags: list[str]) -> None:
    """Never replace manually managed or unsupported Xray inbound clients."""
    inbounds = _inbound_map(config)
    for tag in tags:
        inbound = inbounds.get(tag)
        if inbound is None or inbound.get("protocol") not in SUPPORTED_PROTOCOLS:
            raise ManagedSubscriptionError("Managed Xray inbound changed or was removed")
        settings = inbound.get("settings")
        if not isinstance(settings, dict) or settings.get("clients") not in (None, []):
            raise ManagedSubscriptionError("Managed Xray inbound must have an empty public client list")


def _subscription_client(protocol: str, subscription_uuid: uuid.UUID, settings: dict) -> dict | None:
    """Map stored credential to Xray's third-party client schema.

    Account.email is strictly a technical subscription UUID, not a user's
    contact email or an alternative WayLane identity.
    """
    field = settings.get(protocol)
    if not isinstance(field, dict):
        return None
    identity = str(subscription_uuid)
    if protocol in {"vless", "vmess"}:
        try:
            raw = field["id"]
            credential = str(uuid.UUID(str(raw)))
        except (ValueError, KeyError, TypeError, AttributeError):
            return None
        return {"id": credential, "email": identity, **({"alterId": 0} if protocol == "vmess" else {})}
    if protocol == "trojan":
        password = field.get("password")
        if isinstance(password, str) and 1 <= len(password) <= 256:
            return {"password": password, "email": identity}
    return None


@dataclass(frozen=True)
class Candidate:
    tag: str
    subscription_uuid: uuid.UUID
    credentials: dict = field(repr=False)


@dataclass(frozen=True)
class PreparedProjection:
    tags: list[str]
    config: dict = field(repr=False)
    inbounds: dict[str, dict] = field(repr=False)


@dataclass(frozen=True)
class Projection:
    config: dict = field(repr=False)
    managed_inbounds: int
    client_bindings: int
    candidate_bindings: int


def prepare_projection(config: dict, tags: list[str]) -> PreparedProjection:
    if len(tags) > MAX_MANAGED_INBOUNDS:
        raise ManagedSubscriptionError("Too many managed Xray inbounds")
    validate_managed_inbound_baseline(config, tags)
    result = copy.deepcopy(config)
    return PreparedProjection(tags, result, _inbound_map(result))


def _append_eligible_client(candidate: Candidate, protocol: str, clients: list[dict], credentials_seen: set[str]) -> None:
    if not isinstance(candidate.credentials, dict):
        return
    client = _subscription_client(protocol, candidate.subscription_uuid, candidate.credentials)
    if client is None:
        return  # Missing credentials never grant admission.
    key = client.get("id") or client.get("password")
    if key in credentials_seen:
        raise ManagedSubscriptionError("Duplicate Xray credential in managed inbound")
    credentials_seen.add(key)
    clients.append(client)
    if len(clients) > MAX_USERS_PER_INBOUND:
        raise ManagedSubscriptionError("Too many subscriptions on one Xray inbound")


def project(prepared: PreparedProjection, rows: list[Candidate]) -> Projection:
    tags, result, inbounds = prepared.tags, prepared.config, prepared.inbounds
    if len(rows) > MAX_MANAGED_INBOUNDS * MAX_USERS_PER_INBOUND:
        raise ManagedSubscriptionError("Too many eligible subscription bindings")

    clients_by_tag: dict[str, list[dict]] = {tag: [] for tag in tags}
    credentials_by_tag: dict[str, set[str]] = {tag: set() for tag in tags}
    for candidate in rows:
        _append_eligible_client(candidate, inbounds[candidate.tag]["protocol"],
                                clients_by_tag[candidate.tag], credentials_by_tag[candidate.tag])

    for tag, clients in clients_by_tag.items():
        inbounds[tag]["settings"]["clients"] = clients
    if len(json.dumps(result, separators=(",", ":")).encode()) > MAX_XRAY_PAYLOAD_BYTES:
        raise ManagedSubscriptionError("Managed Xray payload exceeds the size limit")
    return Projection(result, len(tags), sum(len(clients) for clients in clients_by_tag.values()), len(rows))
