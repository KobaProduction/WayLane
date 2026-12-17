"""Present role limit violations using the existing HTTP-facing human-readable units."""

from app.subscription.domain.write_limits import LimitViolation
from app.subscription_display.domain import readable_duration, readable_size


def limit_message(error: LimitViolation) -> str:
    if error.field == "subscriptions":
        return f"Subscription limit reached ({error.bound})"
    label = {"data": "Data limit", "expire": "Expire", "duration": "On-hold duration",
             "timeout": "On-hold timeout", "devices": "HWID limit"}[error.field]
    reason = {"unlimited": "cannot be unlimited; maximum is", "below": "must be at least",
              "above": "cannot exceed"}[error.reason]
    format_value = {"data": readable_size, "devices": str}.get(error.field, readable_duration)
    suffix = " from now" if error.field == "expire" or (error.field == "timeout" and error.reason == "unlimited") else ""
    return f"{label} {reason} {format_value(error.bound)}{suffix}"
