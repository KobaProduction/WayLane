"""Single operator API for subscription delivery, refusal and device events."""

from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import get_db
from app.device_webhook_delivery.adapters.runtime import (
    requeue_exhausted_event,
    retry_pending_events,
)
from app.hwid_policy.adapters import resolve_effective_hwid_settings
from app.models.admin import AdminDetails
from app.models.admin_role import RoleHWIDSettings
from app.models.settings import HeaderPlacement, HWIDSettings, Subscription
from app.models.subscription_access import SubscriptionAccessSnapshot
from app.models.subscription_response_policy import KNOWN_REASONS, ResponsePolicy
from app.settings import subscription_settings
from app.subscription.adapters.access_http import read_subscription_access, update_subscription_access
from app.subscription.adapters.device_events import device_event_summary, recent_device_events
from app.subscription.adapters.renderers.share import encode_title
from app.subscription.adapters.response_presets import BUILTINS
from app.subscription.application.preview_response import (
    PreviewContext,
    PreviewInput,
    PreviewPlan,
    plan_preview,
    select_preview_settings,
)
from app.subscription.domain.delivery_headers import format_headers, place_headers
from app.subscription.domain.render_formats import render_format
from app.subscription.response_policy import (
    Delivery,
    Presentation,
    add_migration_announcement,
    client_language,
    is_happ,
    legacy_link_notice,
    render_denial,
    select_delivery,
)
from app.utils import responses

from .authentication import require_permission

router = APIRouter(prefix="/api/subscription-access", tags=["Subscription Access"])
ACCESS_UNAVAILABLE = {"model": responses.HTTPException, "description": "Subscription settings are not initialized"}
ACCESS_CHANGED = {"model": responses.HTTPException, "description": "Subscription access changed; reload before saving"}


def _journal_scope(admin: AdminDetails) -> int | None:
    if admin.is_owner:
        return None
    if admin.id is None:
        raise HTTPException(403, "Administrator account required")
    return admin.id


@router.get("/device-events")
async def get_device_events(
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("settings", "read")),
):
    return await recent_device_events(db, _journal_scope(admin))


@router.get("/device-events/summary")
async def get_device_event_summary(
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("settings", "read")),
):
    return await device_event_summary(db, _journal_scope(admin))


@router.post("/device-events/retry")
async def retry_device_events(
    admin: AdminDetails = Depends(require_permission("settings", "update")),
):
    return await retry_pending_events(admin_id=_journal_scope(admin))


@router.post("/device-events/{event_id}/requeue")
async def requeue_device_event(
    event_id: UUID,
    admin: AdminDetails = Depends(require_permission("settings", "update")),
):
    if not await requeue_exhausted_event(str(event_id), admin_id=_journal_scope(admin)):
        raise HTTPException(409, "Only exhausted device events can be requeued")
    return {"status": "pending", "event_id": str(event_id)}


@router.get("", response_model=SubscriptionAccessSnapshot, responses={503: ACCESS_UNAVAILABLE})
async def get_subscription_access(
    response: Response,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("settings", "read")),
):
    response.headers["Cache-Control"] = "no-store"
    return await read_subscription_access(db)


@router.put(
    "", response_model=SubscriptionAccessSnapshot,
    responses={
        409: ACCESS_CHANGED,
        422: {"model": responses.FieldOrMessageValidationError, "description": "Invalid subscription access configuration"},
        503: ACCESS_UNAVAILABLE,
    },
)
async def save_subscription_access(
    body: SubscriptionAccessSnapshot,
    response: Response,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("settings", "update")),
):
    response.headers["Cache-Control"] = "no-store"
    return await update_subscription_access(db, body)


@router.get("/presets")
async def system_presets(_: AdminDetails = Depends(require_permission("settings", "read"))):
    return BUILTINS


class PolicyPreview(BaseModel):
    config: ResponsePolicy | None = None
    draft: Subscription | None = None
    hwid: HWIDSettings = Field(default_factory=HWIDSettings)
    role: RoleHWIDSettings | None = None
    device: Literal["known", "new", "missing"] = "known"
    device_limit: int | None = Field(default=None, ge=0)
    device_count: int = Field(default=0, ge=0)
    webhook: Literal["local", "allow", "deny", "timeout", "unavailable"] = "local"
    user_agent: str = Field(default="", max_length=512)
    accept: str = Field(default="*/*", max_length=512)
    accept_language: str = Field(default="en", max_length=512)
    reason: str = "commercial_denied"


class PolicyPreviewResult(BaseModel):
    decision: Literal["normal_subscription", "http_error", "notice_200"]
    status: int = Field(ge=100, le=599)
    matched_rule_id: str | None
    language: Literal["ru", "en", "fa", "zh"]
    preview_title: str | None
    preview_lines: list[str]
    response_headers: dict[str, str]
    effective_client_format: str | None
    format_source: Literal["native_rule", "unmatched"]
    delivery_rule_pattern: str | None
    wire_format: Literal["links", "links_base64"] | None
    reason: str | None
    internal_status: int
    matches: list[int]
    sources: dict[str, str]
    preset: str | None
    body: str
    preview_text: str | None
    note: str


@router.post("/preview", response_model=PolicyPreviewResult)
async def preview_response_policy(
    body: PolicyPreview,
    _: AdminDetails = Depends(require_permission("settings", "read")),
):
    if body.reason not in KNOWN_REASONS and body.reason not in {"allowed", "legacy_link"}:
        raise HTTPException(422, "Unknown scenario")
    settings = await select_preview_settings(
        body.draft, body.config, read=subscription_settings,
        with_policy=lambda persisted, policy: persisted.model_copy(update={"response_policy": policy}),
    )
    delivery = select_delivery(settings, body.user_agent, body.accept)
    plan = _plan_response_preview(body, settings, delivery)
    result = _render_response_preview(body, settings.response_policy, delivery, plan)
    preview = _preview_result(body, settings.response_policy, delivery, plan, result)
    if body.reason == "legacy_link" and not plan.reason:
        _preview_migration(preview, settings, body, delivery)
    return preview


def _preview_migration(preview: PolicyPreviewResult, settings: Subscription, body: PolicyPreview, delivery: Delivery) -> None:
    policy = settings.response_policy
    text = legacy_link_notice(policy, body.accept_language)
    preview.preset = preview.reason = "legacy_link"
    preview.preview_text = text
    preview.sources = {"text": "preset" if preview.language in policy.legacy_link else "system"}
    if delivery.browser or not delivery.client:
        return
    headers = {"announce": encode_title(settings.announce or "")}
    for group in (settings.response_headers, delivery.client.response_headers):
        headers.update(format_headers({k: v for k, v in (group or {}).items() if k.lower() == "announce"}, {}, encode_title))
    add_migration_announcement(headers, text)
    spec = render_format(delivery.client.target)
    inline = settings.header_placement != HeaderPlacement.header and spec is not None and spec.headers_in_body
    published, comments = place_headers(headers, in_body=inline)
    preview.response_headers.update(published)
    preview.body = "\n".join(comments)
    if is_happ(body.user_agent):
        preview.response_headers["sub-info-text"] = encode_title(text)


def _plan_response_preview(body: PolicyPreview, settings: Subscription, delivery: Delivery) -> PreviewPlan:
    draft = PreviewInput(
        reason=body.reason, webhook=body.webhook, device=body.device, explicit_limit=body.device_limit,
        device_count=body.device_count, user_agent=body.user_agent,
    )
    context = PreviewContext(
        commercial_enabled=body.webhook != "local",
        delivery_rejection=delivery.rejection.reason if delivery.rejection else None,
        browser=delivery.browser, allow_browser_config=settings.allow_browser_config,
        show_config_links=settings.browser_display.config_links,
        response_headers=settings.response_headers,
        client_headers=delivery.client.response_headers if delivery.client else None,
    )
    return plan_preview(draft, context, resolve_effective_hwid_settings(body.hwid, body.role))


def _render_response_preview(
    body: PolicyPreview, policy: ResponsePolicy, delivery: Delivery, plan: PreviewPlan,
) -> Presentation | None:
    if not plan.reason:
        return None
    return render_denial(
        policy, reason=plan.reason, user_agent=body.user_agent, accept=body.accept,
        language=body.accept_language, client_format=delivery.target, client=delivery.client, status=plan.status,
    )


def _preview_result(
    body: PolicyPreview, policy: ResponsePolicy, delivery: Delivery, plan: PreviewPlan,
    result: Presentation | None,
) -> PolicyPreviewResult:
    response = result.response if result else None
    wire = result.wire_format if result else None
    decision = "normal_subscription" if not plan.reason else "notice_200" if wire else "http_error"
    return PolicyPreviewResult(
        decision=decision, status=response.status_code if response else plan.status,
        internal_status=plan.status, reason=plan.reason, wire_format=wire, matches=delivery.matches,
        matched_rule_id=result.rule.id if result and result.rule else None,
        language=client_language(body.accept_language, policy.default_language),
        response_headers=dict(response.headers) if response else plan.success_headers,
        body=bytes(response.body).decode() if response else "",
        **_preview_client(delivery),
        **_preview_message(result),
        note="Simulation only. Live subscription data and working configurations are excluded.",
    )


def _preview_client(delivery: Delivery) -> dict:
    return {
        "effective_client_format": "html" if delivery.browser else delivery.target,
        "format_source": "native_rule" if delivery.client else "unmatched",
        "delivery_rule_pattern": delivery.client.pattern if delivery.client else None,
    }


def _preview_message(result: Presentation | None) -> dict:
    message = result.message if result else None
    if message is None:
        return {"preview_title": None, "preview_text": None, "preview_lines": [], "preset": None, "sources": {}}
    return {
        "preview_title": message.notice.title, "preview_text": message.text, "preview_lines": message.notice.lines,
        "preset": message.preset, "sources": message.sources,
    }
