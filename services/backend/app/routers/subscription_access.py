"""Single operator API for subscription delivery, refusal and device events."""

from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import get_db
from app.db.subscription_events import subscription_device_events
from app.models.admin import AdminDetails
from app.models.admin_role import RoleHWIDSettings
from app.models.settings import HWIDSettings, Subscription
from app.models.subscription_access import SubscriptionAccessSnapshot
from app.models.subscription_response_policy import KNOWN_REASONS, ResponsePolicy
from app.operation.subscription import SubscriptionOperation
from app.operation.subscription_access import read_subscription_access, update_subscription_access
from app.settings import subscription_settings
from app.subscription.device_webhook import (
    requeue_exhausted_event,
    retry_pending_events,
)
from app.subscription.presets import BUILTINS
from app.subscription.response_policy import client_language, is_happ, render_denial, select_delivery
from app.utils.hwid import resolve_effective_hwid_settings

from .authentication import require_permission

router = APIRouter(prefix="/api/subscription-access", tags=["Subscription Access"])


@router.get("/device-events")
async def get_device_events(
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("settings", "read")),
):
    rows = (
        (
            await db.execute(
                select(
                    subscription_device_events.c.id,
                    subscription_device_events.c.event_type,
                    subscription_device_events.c.status,
                    subscription_device_events.c.attempts,
                    subscription_device_events.c.last_error,
                    subscription_device_events.c.created_at,
                    subscription_device_events.c.delivered_at,
                    subscription_device_events.c.next_attempt_at,
                )
                .order_by(subscription_device_events.c.created_at.desc())
                .limit(100)
            )
        )
        .mappings()
        .all()
    )
    return [dict(row) for row in rows]


@router.get("/device-events/summary")
async def get_device_event_summary(
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("settings", "read")),
):
    rows = (
        await db.execute(
            select(subscription_device_events.c.status, func.count()).group_by(subscription_device_events.c.status)
        )
    ).all()
    return {status: count for status, count in rows}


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


@router.get("", response_model=SubscriptionAccessSnapshot)
async def get_subscription_access(
    response: Response,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("settings", "read")),
):
    response.headers["Cache-Control"] = "no-store"
    return await read_subscription_access(db)


@router.put("", response_model=SubscriptionAccessSnapshot)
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
    settings = body.draft or await subscription_settings()
    if body.config is not None and body.draft is None:
        settings = settings.model_copy(update={"response_policy": body.config})
    policy = settings.response_policy
    delivery = select_delivery(settings, body.user_agent, body.accept)
    effective = resolve_effective_hwid_settings(body.hwid, body.role)
    reason = body.reason
    if reason in ("commercial_denied", "payment_required") and settings.commercial_access_webhook.enabled:
        reason = {"allow": "allowed", "timeout": "webhook_timeout", "unavailable": "service_unavailable"}.get(
            body.webhook, reason
        )
    if reason in ("allowed", "hwid_required", "device_limit", "client_blocked", "unsupported_client"):
        if delivery.rejection:
            reason = delivery.rejection.reason
        elif reason in ("client_blocked", "allowed"):
            reason = None
            check_device = not delivery.browser or (
                settings.allow_browser_config and settings.browser_display.config_links and body.device != "missing"
            )
            if check_device and effective and effective.enabled and body.device_limit != 0:
                limit = SubscriptionOperation.resolve_subscription_hwid_limit(body.device_limit, effective)
                if body.device == "missing" and SubscriptionOperation.is_hwid_enabled(
                    body.hwid, effective, body.device_limit
                ):
                    reason = "hwid_required"
                elif body.device == "new" and limit and body.device_count >= limit:
                    reason = "device_limit"
    status = {
        "invalid_link": 404,
        "unsupported_client": 406,
        "rate_limited": 429,
        "service_unavailable": 503,
        "webhook_timeout": 503,
        None: 200,
    }.get(reason, 403)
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
    headers = {"sub-info-text": "0"} if not reason and is_happ(body.user_agent) else {}
    if not reason and delivery.client and not delivery.browser:
        for group in (settings.response_headers, delivery.client.response_headers):
            for name, value in group.items():
                if name.strip().lower() == "providerid" and value:
                    headers["providerid"] = str(value).strip()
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
        response_headers=dict(response.headers) if response else headers,
        body=bytes(response.body).decode() if response else "",
        effective_client_format="html" if delivery.browser else delivery.target,
        format_source="native_rule" if delivery.client else "unmatched",
        delivery_rule_pattern=delivery.client.pattern if delivery.client else None,
        wire_format=result.wire_format if result else None,
        note="Simulation only. Live subscription data and working configurations are excluded.",
    )
