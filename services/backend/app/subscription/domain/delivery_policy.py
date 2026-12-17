"""Subscription response selection, negotiation and deny presentation policy."""

import re
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from typing import Literal, Protocol

type Locale = Literal["ru", "en", "fa", "zh"]
type WireFormat = Literal["links", "links_base64"]
type ResponseKind = Literal["inert", "html", "json", "unhandled"]

_GENERIC_FAILURE_REASONS = {
    403: "access_denied", 404: "invalid_link", 406: "unsupported_client",
    429: "rate_limited", 503: "service_unavailable",
}


def generic_failure_reason(status: int) -> str | None:
    return _GENERIC_FAILURE_REASONS.get(status)


LOCALES: tuple[Locale, ...] = ("ru", "en", "fa", "zh")


class Target(Protocol):
    @property
    def value(self) -> str: ...


class ClientRule(Protocol):
    @property
    def target(self) -> Target: ...
    @property
    def blocked(self) -> bool: ...
    def matches(self, agent: str) -> bool: ...


class RefusalRule(Protocol):
    @property
    def active(self) -> bool: ...
    @property
    def reason(self) -> str: ...
    @property
    def ua_value(self) -> str: ...
    @property
    def ua_match(self) -> str: ...
    @property
    def mode(self) -> str: ...
    @property
    def status(self) -> int | None: ...
    @property
    def response_headers(self) -> Mapping[str, str]: ...


@dataclass(frozen=True)
class Rejection:
    reason: str
    detail: str
    status: int


@dataclass(frozen=True)
class DeliverySelection[Client]:
    client: Client | None
    target: str | None
    browser: bool
    rejection: Rejection | None
    matches: list[int]


@dataclass(frozen=True)
class HeadSelection[Client]:
    browser_request: bool
    html: bool
    client: Client | None
    rejection: Rejection | None


def first_client_rule[Client: ClientRule](rules: Sequence[Client], agent: str) -> Client | None:
    return next((rule for rule in rules if rule.matches(agent)), None)


def blocked_client(
    client: ClientRule | None, refusals: Sequence[RefusalRule], agent: str,
) -> Rejection | None:
    if (client and client.blocked) or matching_refusal(refusals, agent, "client_blocked") is not None:
        return Rejection("client_blocked", "Client blocked by delivery policy", 403)
    return None


def choose_head_delivery[Client: ClientRule](
    *, accept: str, browser_disabled: bool, find_client: Callable[[], Client | None],
) -> HeadSelection[Client]:
    # Explicit HTML in a HEAD request remains a metadata query even for Happ.
    browser = accepts_browser_html(accept)
    if browser and not browser_disabled:
        return HeadSelection(browser, True, None, None)
    client = find_client()
    target = client.target.value if client and client.target else None
    rejection = None
    if not target or target == "block":
        rejection = Rejection("unsupported_client", "Client not supported", 406)
    return HeadSelection(browser, False, client, rejection)


def choose_delivery[Client: ClientRule](
    rules: Sequence[Client], refusals: Sequence[RefusalRule], *, agent: str, accept: str, browser_disabled: bool,
) -> DeliverySelection[Client]:
    matches = [index for index, rule in enumerate(rules) if rule.matches(agent)]
    client = rules[matches[0]] if matches else None
    browser = not is_happ(agent) and not browser_disabled and accepts_browser_html(accept)
    target = client.target.value if client else None
    rejection = blocked_client(client, refusals, agent)
    if rejection is None and not browser and target in (None, "block"):
        rejection = Rejection("unsupported_client", "Client not supported", 406)
    return DeliverySelection(client, target, browser, rejection, matches)


def preferred_rule[Rule: RefusalRule](
    client_rules: Sequence[Rule], global_rules: Sequence[Rule], common: Mapping[str, Rule],
    *, agent: str, reason: str,
) -> Rule | None:
    rule = next((r for r in client_rules if r.active and r.reason == reason), None)
    return rule or matching_refusal(global_rules, agent, reason) or common.get(reason)


@dataclass(frozen=True)
class RefusalPlan:
    kind: ResponseKind
    status: int
    wire: WireFormat | None
    headers: dict[str, str]


def plan_refusal(
    rule: RefusalRule | None, *, reason: str, happ: bool, accept: str, format_name: str | None,
    use_default: bool, status: int,
) -> RefusalPlan:
    if reason == "unsupported_client" and format_name in (None, "block"):
        format_name = "links_base64"
    headers = _refusal_headers(rule, happ=happ)
    if _can_send_notice(rule, happ=happ, accept=accept, format_name=format_name):
        wire = "links_base64" if happ or format_name == "links_base64" else "links"
        return RefusalPlan("inert", 200, wire, headers)
    if (rule and rule.mode == "http_error") or (not rule and use_default):
        kind = "html" if accepts_browser_html(accept) else "json"
        return RefusalPlan(kind, (rule and rule.status) or status, None, headers)
    return RefusalPlan("unhandled", status, None, {})


def _refusal_headers(rule: RefusalRule | None, *, happ: bool) -> dict[str, str]:
    if not rule:
        return {}
    headers = {key: value for key, value in rule.response_headers.items() if key.lower() != "new-url"}
    if happ:
        return {key: value for key, value in headers.items() if not key.lower().startswith(("sub-expire", "sub-info-"))}
    return headers


def _can_send_notice(rule: RefusalRule | None, *, happ: bool, accept: str, format_name: str | None) -> bool:
    return happ or bool(
        rule and rule.mode == "notice_200" and accepts_inert_text(accept) and format_name in ("links", "links_base64")
    )


def matching_refusal[Rule: RefusalRule](rules: Sequence[Rule], user_agent: str, reason: str) -> Rule | None:
    agent = user_agent[:512].casefold()
    for rule in rules:
        if not rule.active or rule.reason != reason:
            continue
        value = rule.ua_value.casefold()
        if not value or (
            rule.ua_match == "contains" and value in agent
        ) or (
            rule.ua_match == "prefix" and agent.startswith(value)
        ) or (rule.ua_match == "exact" and agent == value):
            return rule
    return None


def is_happ(agent: str) -> bool:
    return bool(re.search(r"(?i)(?:^|[ (;/])happ(?=$|[ /;()_-]|\d)", agent))


def client_language(header: str, default: Locale = "en") -> Locale:
    """Weighted Accept-Language, falling back to English."""
    accepted: list[tuple[float, int, Locale]] = []
    for position, entry in enumerate(header[:512].split(",")):
        bits = entry.strip().split(";")
        primary = bits[0].strip().lower().split("-", 1)[0]
        if primary not in LOCALES:
            continue
        try:
            quality = next(
                (float(bit.strip()[2:]) for bit in bits[1:] if bit.strip().startswith("q=")), 1.0,
            )
        except ValueError:
            continue
        if 0 < quality <= 1:
            accepted.append((quality, -position, primary))
    return max(accepted)[2] if accepted else default


def _parse_qvalue(value: str) -> float:
    """Parse the RFC qvalue form: 0..1 with at most three fractional digits."""
    if value in {"0", "1"}:
        return float(value)
    if value.startswith("0.") and len(value[2:]) <= 3 and all(char in "0123456789" for char in value[2:]):
        return float(value)
    if value.startswith("1.") and len(value[2:]) <= 3 and all(char == "0" for char in value[2:]):
        return 1.0
    return 0.0


def _parse_accept_header(accept: str) -> list[tuple[str, float]]:
    """Parse media ranges and normalize malformed or out-of-range qvalues to zero."""
    accepted: list[tuple[str, float]] = []
    for entry in accept.split(","):
        parts = entry.strip().split(";")
        media_type = parts[0].strip().lower()
        if "/" not in media_type:
            continue
        quality = 1.0
        for parameter in parts[1:]:
            key, separator, value = parameter.strip().partition("=")
            if separator and key.strip().lower() == "q":
                quality = _parse_qvalue(value.strip()) if separator else 0.0
                break
        accepted.append((media_type, quality))
    return accepted


def _quality_for(accepted: list[tuple[str, float]], media_type: str) -> float:
    """Resolve a representation's quality using the most specific matching range."""
    exact = [quality for candidate, quality in accepted if candidate == media_type]
    if exact:
        return max(exact)

    major_type = media_type.split("/", 1)[0]
    type_wildcard = f"{major_type}/*"
    wildcard = [quality for candidate, quality in accepted if candidate == type_wildcard]
    if wildcard:
        return max(wildcard)

    any_type = [quality for candidate, quality in accepted if candidate == "*/*"]
    return max(any_type, default=0.0)


def accepts_browser_html(accept: str) -> bool:
    """Recognize browser intent only when explicit HTML is not less preferred than plain text."""
    if not accept or len(accept) > 2048:
        return False

    accepted = _parse_accept_header(accept)
    browser_types = ("text/html", "application/xhtml+xml")
    explicitly_accepted = [
        media_type for media_type in browser_types
        if any(candidate == media_type and quality > 0 for candidate, quality in accepted)
    ]
    if not explicitly_accepted:
        return False

    html_quality = max(_quality_for(accepted, media_type) for media_type in explicitly_accepted)
    plain_quality = _quality_for(accepted, "text/plain")
    return html_quality > 0 and html_quality >= plain_quality


def accepts_inert_text(accept: str) -> bool:
    """Allow inert text only when text is acceptable and explicit formats do not conflict."""
    if not accept.strip():
        return True
    if len(accept) > 2048:
        return False

    accepted = _parse_accept_header(accept)
    if _quality_for(accepted, "text/plain") <= 0 or accepts_browser_html(accept):
        return False

    # Preserve the product rule that an explicit non-text client request must
    # opt into text explicitly; a generic */* fallback is not sufficient.
    explicit_text = any(
        media_type in {"text/plain", "text/*"} and quality > 0
        for media_type, quality in accepted
    )
    explicit_non_text = any(
        media_type not in {
            "*/*", "text/plain", "text/*", "text/html", "application/xhtml+xml",
        }
        and quality > 0
        for media_type, quality in accepted
    )
    return not explicit_non_text or explicit_text
