"""Simulation only: decide the internal reason without issuing access or registering devices."""

from dataclasses import dataclass

from app.subscription.domain.device import DevicePolicy, device_limit, requires_device


@dataclass(frozen=True)
class PreviewFacts:
    reason: str
    commercial_enabled: bool
    webhook: str
    delivery_rejection: str | None
    check_device: bool
    device: str
    explicit_limit: int | None
    device_count: int


def _commercial_outcome(facts: PreviewFacts) -> str:
    reason = "allowed" if facts.reason == "legacy_link" else facts.reason
    if facts.reason == "legacy_link" and facts.webhook in {"deny", "timeout", "unavailable"}:
        reason = "commercial_denied"
    if reason in ("commercial_denied", "payment_required") and facts.commercial_enabled:
        reason = {"allow": "allowed", "timeout": "webhook_timeout", "unavailable": "service_unavailable"}.get(
            facts.webhook, reason
        )
    return reason


def preview_reason(facts: PreviewFacts, policy: DevicePolicy | None) -> str | None:
    reason = _commercial_outcome(facts)
    if reason not in ("allowed", "hwid_required", "device_limit", "client_blocked", "unsupported_client"):
        return reason
    if facts.delivery_rejection:
        return facts.delivery_rejection
    if reason not in ("client_blocked", "allowed"):
        return reason
    if not facts.check_device or policy is None or not policy.enabled or facts.explicit_limit == 0:
        return None
    if facts.device == "missing" and requires_device(facts.explicit_limit, policy):
        return "hwid_required"
    limit = device_limit(facts.explicit_limit, policy)
    if facts.device == "new" and limit and facts.device_count >= limit:
        return "device_limit"
    return None


def internal_status(reason: str | None) -> int:
    return {"invalid_link": 404, "unsupported_client": 406, "rate_limited": 429,
            "service_unavailable": 503, "webhook_timeout": 503, None: 200}.get(reason, 403)
