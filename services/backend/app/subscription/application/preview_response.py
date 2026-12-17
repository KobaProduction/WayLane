"""Plan a no-write subscription response preview from editorial inputs."""

from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass

from app.subscription.domain.delivery_policy import is_happ
from app.subscription.domain.device import DevicePolicy
from app.subscription.domain.preview import PreviewFacts, internal_status, preview_reason


async def select_preview_settings[Settings, Policy](
    draft: Settings | None, override: Policy | None, *,
    read: Callable[[], Awaitable[Settings]],
    with_policy: Callable[[Settings, Policy], Settings],
) -> Settings:
    settings = draft or await read()
    if override is not None and draft is None:
        return with_policy(settings, override)
    return settings


@dataclass(frozen=True, kw_only=True)
class PreviewInput:
    reason: str
    webhook: str
    device: str
    explicit_limit: int | None
    device_count: int
    user_agent: str


@dataclass(frozen=True, kw_only=True)
class PreviewContext:
    commercial_enabled: bool
    delivery_rejection: str | None
    browser: bool
    allow_browser_config: bool
    show_config_links: bool
    response_headers: Mapping[str, object]
    client_headers: Mapping[str, object] | None


@dataclass(frozen=True)
class PreviewPlan:
    reason: str | None
    status: int
    success_headers: dict[str, str]


def plan_preview(draft: PreviewInput, context: PreviewContext, policy: DevicePolicy | None) -> PreviewPlan:
    facts = PreviewFacts(
        reason=draft.reason, commercial_enabled=context.commercial_enabled, webhook=draft.webhook,
        delivery_rejection=context.delivery_rejection,
        check_device=not context.browser or (
            context.allow_browser_config and context.show_config_links and draft.device != "missing"
        ),
        device=draft.device, explicit_limit=draft.explicit_limit, device_count=draft.device_count,
    )
    reason = preview_reason(facts, policy)
    headers = _preview_success_headers(draft.user_agent, context) if not reason else {}
    return PreviewPlan(reason, internal_status(reason), headers)


def _preview_success_headers(agent: str, context: PreviewContext) -> dict[str, str]:
    headers = {"sub-info-text": "0"} if is_happ(agent) else {}
    if context.client_headers is None or context.browser:
        return headers
    for group in (context.response_headers, context.client_headers):
        for name, value in group.items():
            if name.strip().lower() == "providerid" and value:
                headers["providerid"] = str(value).strip()
    return headers
