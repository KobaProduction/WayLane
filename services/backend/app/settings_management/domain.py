"""Rules for the general control-panel settings write, not subscription access."""

from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True)
class SettingsPatch:
    sections: dict[str, Any]


class SubscriptionSettingsOwnedElsewhere(Exception):
    """Subscription access and custom variables require their dedicated write path."""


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
