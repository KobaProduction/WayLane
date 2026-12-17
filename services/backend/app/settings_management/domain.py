"""Rules for the general control-panel settings write, not subscription access."""

from collections import Counter, defaultdict
from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True)
class SettingsPatch:
    sections: dict[str, Any]


class SubscriptionSettingsOwnedElsewhere(Exception):
    """Subscription access and custom variables require their dedicated write path."""


# A read view uses this non-secret string for configured destinations. On PUT,
# it can only retain a credential already saved for the exact same URL.
WEBHOOK_SECRET_UNCHANGED = "[configured]"


class WebhookSecretUnavailable(Exception):
    """A redacted value cannot be resolved to a saved secret at this destination."""


def preserve_webhook_secrets(previous: dict | None, incoming: dict) -> dict:
    destinations = incoming.get("webhooks") or []
    if not any(entry["secret"] == WEBHOOK_SECRET_UNCHANGED for entry in destinations):
        return incoming
    previous_secrets = defaultdict(list)
    for entry in (previous or {}).get("webhooks") or []:
        if isinstance(entry, dict) and isinstance(entry.get("url"), str) and isinstance(entry.get("secret"), str):
            previous_secrets[entry["url"]].append(entry["secret"])
    requested_counts = Counter(entry["url"] for entry in destinations)
    offsets = Counter()
    updated = []
    for entry in destinations:
        url = entry["url"]
        index = offsets[url]
        offsets[url] += 1
        if entry["secret"] == WEBHOOK_SECRET_UNCHANGED:
            retained = _retained_secret(previous_secrets[url], requested_counts[url], index)
            entry = {**entry, "secret": retained}
        updated.append(entry)
    return {**incoming, "webhooks": updated}


def _retained_secret(saved: list[str], count: int, index: int) -> str:
    if saved and len(set(saved)) == 1 and saved[0]:
        return saved[0]
    # Preserve the existing occurrence order for an unchanged duplicate group.
    if len(saved) == count and saved[index]:
        return saved[index]
    raise WebhookSecretUnavailable


def validate_general_patch(patch: SettingsPatch) -> None:
    sections = patch.sections
    general = sections.get("general") or {}
    if sections.get("hwid") is not None or sections.get("subscription") is not None:
        raise SubscriptionSettingsOwnedElsewhere
    if general.get("custom_variables") is not None:
        raise SubscriptionSettingsOwnedElsewhere


def general_with_subscription_variables(general: dict, subscription: dict) -> dict:
    return {**general, "custom_variables": subscription["custom_variables"]}


def settings_with_subscription_variables(sections: dict[str, Any]) -> dict[str, Any]:
    general, subscription = sections.get("general"), sections.get("subscription")
    if general is None or subscription is None:
        return sections
    return {**sections, "general": general_with_subscription_variables(general, subscription)}
