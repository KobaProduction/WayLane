"""Single operator API for subscription delivery, refusal and device events."""

from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import get_db
from app.models.admin import AdminDetails
from app.models.admin_role import RoleHWIDSettings
from app.models.settings import HWIDSettings, Subscription
from app.models.subscription_access import SubscriptionAccessSnapshot
from app.models.subscription_response_policy import KNOWN_REASONS, ResponsePolicy
from app.operation.subscription_access import read_subscription_access, update_subscription_access
from app.settings import subscription_settings
from app.subscription.adapters.device_events import device_event_summary, recent_device_events
from app.subscription.application.preview_response import (
    PreviewContext,
    PreviewInput,
    plan_preview,
    select_preview_settings,
)
from app.subscription.device_webhook import (
    requeue_exhausted_event,
    retry_pending_events,
)
from app.subscription.presets import BUILTINS
from app.subscription.response_policy import client_language, render_denial, select_delivery
from app.utils import responses
from app.utils.hwid import resolve_effective_hwid_settings

from .authentication import require_permission

router = APIRouter(prefix="/api/subscription-access", tags=["Subscription Access"])
ACCESS_UNAVAILABLE = {"model": responses.HTTPException, "description": "Subscription settings are not initialized"}
ACCESS_CHANGED = {"model": responses.HTTPException, "description": "Subscription access changed; reload before saving"}


@router.get("/device-events")
async def get_device_events(
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("settings", "read")),
):
    return await recent_device_events(db)


@router.get("/device-events/summary")
async def get_device_event_summary(
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("settings", "read")),
):
    return await device_event_summary(db)


@router.post("/device-events/retry")
async def retry_device_events(
    _: AdminDetails = Depends(require_permission("settings", "update")),
):
    return await retry_pending_events()


@router.post("/device-events/{event_id}/requeue")
async def requeue_device_event(
    event_id: UUID,
    _: AdminDetails = Depends(require_permission("settings", "update")),
):
    if not await requeue_exhausted_event(str(event_id)):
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
    if body.reason not in KNOWN_REASONS and body.reason != "allowed":
        raise HTTPException(422, "Unknown scenario")
    settings = await select_preview_settings(
        body.draft, body.config, read=subscription_settings,
        with_policy=lambda persisted, policy: persisted.model_copy(update={"response_policy": policy}),
    )
    policy = settings.response_policy
    delivery = select_delivery(settings, body.user_agent, body.accept)
    effective = resolve_effective_hwid_settings(body.hwid, body.role)
    draft = PreviewInput(
        reason=body.reason, webhook=body.webhook, device=body.device, explicit_limit=body.device_limit,
        device_count=body.device_count, user_agent=body.user_agent,
    )
    context = PreviewContext(
        commercial_enabled=settings.commercial_access_webhook.enabled,
        delivery_rejection=delivery.rejection.reason if delivery.rejection else None,
        browser=delivery.browser, allow_browser_config=settings.allow_browser_config,
        show_config_links=settings.browser_display.config_links,
        response_headers=settings.response_headers,
        client_headers=delivery.client.response_headers if delivery.client else None,
    )
    plan = plan_preview(draft, context, effective)
    reason, status = plan.reason, plan.status
    result = (
        render_denial(
            policy,
            reason=reason,
            user_agent=body.user_agent,
            accept=body.accept,
            language=body.accept_language,
            client_format=delivery.target,
            client=delivery.client,
            status=status,
        )
        if reason
        else None
    )
    response = result.response if result else None
    message = result.message if result else None
    decision = "normal_subscription" if not reason else "notice_200" if result.wire_format else "http_error"
    return PolicyPreviewResult(
        decision=decision,
        status=response.status_code if response else status,
        internal_status=status,
        reason=reason,
        matches=delivery.matches,
        matched_rule_id=result.rule.id if result and result.rule else None,
        language=client_language(body.accept_language, policy.default_language),
        preview_title=message.notice.title if message else None,
        preview_text=message.text if message else None,
        preview_lines=message.notice.lines if message else [],
        preset=message.preset if message else None,
        sources=message.sources if message else {},
        response_headers=dict(response.headers) if response else plan.success_headers,
        body=bytes(response.body).decode() if response else "",
        effective_client_format="html" if delivery.browser else delivery.target,
        format_source="native_rule" if delivery.client else "unmatched",
        delivery_rule_pattern=delivery.client.pattern if delivery.client else None,
        wire_format=result.wire_format if result else None,
        note="Simulation only. Live subscription data and working configurations are excluded.",
    )
