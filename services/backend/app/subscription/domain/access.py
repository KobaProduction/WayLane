"""Invariants of the single configuration document shared by delivery and device access."""

import json
from dataclasses import dataclass
from hashlib import sha256

from .webhook_policy import validate_destination


class SubscriptionAccessConflict(Exception):
    """The submitted revision is stale."""


class SubscriptionAccessUnavailable(Exception):
    """The settings row is missing."""


class InvalidAccessConfiguration(ValueError):
    """A normalized configuration violates an access invariant."""


@dataclass(frozen=True)
class AccessSnapshot:
    etag: str
    config: dict
    hwid: dict | None


def versioned(config: dict, hwid: dict) -> AccessSnapshot:
    encoded = json.dumps([config, hwid], sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return AccessSnapshot("sha256:" + sha256(encoded).hexdigest(), config, hwid)


def resolve_update(current: AccessSnapshot, submitted: AccessSnapshot) -> tuple[AccessSnapshot, bool]:
    """The caller holds the lock from reading current through writing this result."""
    if submitted.etag != current.etag:
        raise SubscriptionAccessConflict
    hwid = current.hwid if submitted.hwid is None else submitted.hwid
    if current.config == submitted.config and current.hwid == hwid:
        return current, False
    return versioned(submitted.config, hwid), True


def check_response_headers(config: dict) -> None:
    clients = config.get("rules", ())
    policy = config.get("response_policy", {})
    groups = [config, *clients, *policy.get("rules", ()), *policy.get("common", {}).values()]
    groups.extend(response for client in clients for response in client.get("responses", ()))
    if any(key.strip().lower() == "new-url" for group in groups for key in group.get("response_headers", {})):
        raise InvalidAccessConfiguration("new-url is generated for legacy subscription requests")


@dataclass(frozen=True)
class WebhookTarget:
    url: str | None
    private: bool
    enabled: bool
    missing_message: str


def webhook_targets(config: dict) -> tuple[WebhookTarget, WebhookTarget]:
    device = config["device_events"]
    commercial = config["commercial_access_webhook"]
    return (
        WebhookTarget(device.get("webhook_url"), device["allow_private_network"], device["webhook_enabled"],
                      "Device webhook URL is required when delivery is enabled"),
        WebhookTarget(commercial.get("webhook_url"), commercial["allow_private_network"], commercial["enabled"],
                      "Commercial access webhook URL is required when the check is enabled"),
    )


def check_delivery_requirements(targets: tuple[WebhookTarget, ...], *, signing_ready: bool) -> None:
    for target in targets:
        if target.enabled and not target.url:
            raise InvalidAccessConfiguration(target.missing_message)
    if any(target.enabled for target in targets) and not signing_ready:
        raise InvalidAccessConfiguration("Configure a signing secret for this administrator")


def validate_owner_change(
    document: dict, previous: dict, *, signing_ready: bool, private_allowed: bool, local_test: bool,
) -> bool:
    """Return whether pending device events must be detached from the previous destination."""
    targets = webhook_targets(document)
    check_delivery_requirements(targets, signing_ready=signing_ready)
    for target, old in zip(targets, webhook_targets(previous), strict=True):
        if target.private and not private_allowed and not (old.private and old.url == target.url):
            raise InvalidAccessConfiguration("Only the panel owner can approve private webhook destinations")
        if target.url:
            validate_destination(target.url, private_approved=target.private, local_test=local_test)
    return document["device_events"] != previous["device_events"]
