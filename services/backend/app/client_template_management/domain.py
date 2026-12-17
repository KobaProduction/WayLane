"""Template document shape and lifecycle rules with no persistence or codecs."""

from collections.abc import Sequence
from dataclasses import dataclass


class TemplateRejected(Exception):
    def __init__(self, status: int, detail: str):
        self.status, self.detail = status, detail
        super().__init__(detail)


@dataclass(frozen=True)
class TemplateRef:
    id: int
    name: str
    kind: str
    is_default: bool
    is_system: bool


def initial_flags(type_count: int, requested_default: bool) -> tuple[bool, bool]:
    first = type_count == 0
    return requested_default or first, first


def validate_decoded(kind: str, parsed: object) -> None:
    if kind in {"user_agent", "grpc_user_agent"}:
        _validate_agents(parsed)
    if kind in {"xray_subscription", "singbox_subscription"}:
        _validate_proxies(parsed)


def _validate_agents(parsed: object) -> None:
    if not isinstance(parsed, dict):
        raise TypeError("Subscription-Agent template content must render to a JSON object")
    agents = parsed.get("list")
    if not isinstance(agents, list):
        raise TypeError("Subscription-Agent template content must contain a 'list' field with an array of strings")
    if not agents:
        raise ValueError("Subscription-Agent template content must contain at least one Subscription-Agent string")


def _validate_proxies(parsed: object) -> None:
    if not isinstance(parsed, dict):
        raise TypeError("Subscription template content must render to a JSON object")
    for field in ("inbounds", "outbounds"):
        proxies = parsed.get(field)
        if not isinstance(proxies, list):
            raise TypeError(f"Subscription template content must contain a '{field}' field with an array of proxy objects")
        if not proxies:
            raise ValueError(f"Subscription template content must contain at least one {field[:-1]} proxy")


def validate_default_edit(current: TemplateRef, make_default: bool | None) -> None:
    if make_default is False and current.is_default:
        raise TemplateRejected(400, "Cannot unset default template directly. Set another template as default instead.")


def require_not_system(current: TemplateRef, *, batch: bool) -> None:
    if current.is_system:
        name = f" {current.name}" if batch else ""
        raise TemplateRejected(403, f"Cannot delete system template{name}")


def require_remaining(total: int, selected: int, *, kind: str | None) -> None:
    if total <= selected:
        message = "Cannot delete the last template for this type" if kind is None else f"Cannot delete the last template for type {kind}"
        raise TemplateRejected(403, message)


def group_delete_selection(ids: Sequence[int], rows: Sequence[TemplateRef]) -> dict[str, list[TemplateRef]]:
    if set(ids) - {row.id for row in rows}:
        raise TemplateRejected(404, "Client template not found")
    by_kind: dict[str, list[TemplateRef]] = {}
    for row in rows:
        require_not_system(row, batch=True)
        by_kind.setdefault(row.kind, []).append(row)
    return by_kind
