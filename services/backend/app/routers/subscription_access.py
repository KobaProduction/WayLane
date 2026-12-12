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
from app.models.subscription_access import SubscriptionAccessSnapshot
from app.models.subscription_response_policy import ResponsePolicy, ResponseRule
from app.operation.subscription import SubscriptionOperation
from app.operation.subscription_access import read_subscription_access, update_subscription_access
from app.settings import subscription_settings
from app.subscription.device_webhook import (
    requeue_exhausted_event,
    retry_pending_events,
)
from app.subscription.response_policy import (
    client_language,
    evaluate_response,
    matches_success_denial,
    matching_rule,
    notice_for_reason,
)

from .authentication import require_permission

router = APIRouter(prefix="/api/subscription-access", tags=["Subscription Access"])


@router.get("/device-events")
async def get_device_events(
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("settings", "read")),
):
    rows = (await db.execute(
        select(
            subscription_device_events.c.id,
            subscription_device_events.c.event_type,
            subscription_device_events.c.status,
            subscription_device_events.c.attempts,
            subscription_device_events.c.last_error,
            subscription_device_events.c.created_at,
            subscription_device_events.c.delivered_at,
            subscription_device_events.c.next_attempt_at,
        ).order_by(subscription_device_events.c.created_at.desc()).limit(100)
    )).mappings().all()
    return [dict(row) for row in rows]


@router.get("/device-events/summary")
async def get_device_event_summary(
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("settings", "read")),
):
    rows = (await db.execute(
        select(subscription_device_events.c.status, func.count()).group_by(subscription_device_events.c.status)
    )).all()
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


class PolicyPreview(BaseModel):
    config: ResponsePolicy
    user_agent: str = Field(default="", max_length=512)
    accept: str = Field(default="*/*", max_length=512)
    accept_language: str = Field(default="en", max_length=512)
    client_format: Literal[
        "auto", "links", "links_base64", "clash", "clash_meta",
        "xray", "wireguard", "sing_box", "outline", "other",
    ] = "auto"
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
    format_source: Literal["native_rule", "unmatched", "explicit"]
    delivery_rule_pattern: str | None
    wire_format: Literal["links", "links_base64"] | None
    note: str


@router.post("/preview", response_model=PolicyPreviewResult)
async def preview_response_policy(
    body: PolicyPreview,
    _: AdminDetails = Depends(require_permission("settings", "read")),
):
    reason = body.reason
    ResponseRule(id="preview", name="Preview", reason=reason)
    client_format = body.client_format if body.client_format not in ("auto", "other") else None
    source = "explicit"
    delivery_pattern = None
    if body.client_format == "auto":
        try:
            settings = await subscription_settings()
            selected = SubscriptionOperation.detect_client_rule(body.user_agent, settings.rules)
        except Exception as error:
            raise HTTPException(503, "Delivery settings unavailable for preview") from error
        client_format = selected.target.value if selected else None
        delivery_pattern = selected.pattern if selected else None
        source = "native_rule" if selected else "unmatched"

    rule = matching_rule(body.config, body.user_agent, reason)
    http_status = {"invalid_link": 404, "unsupported_client": 406, "rate_limited": 429}.get(reason, 403)
    response = evaluate_response(
        body.config, reason=reason, user_agent=body.user_agent,
        accept=body.accept, language=body.accept_language, client_format=client_format,
    )
    language = client_language(body.accept_language)
    notice = notice_for_reason(body.config, reason, language) if rule else None
    unsupported = body.client_format == "auto" and client_format in (None, "block")
    matched_block = reason == "client_blocked" and matches_success_denial(body.config, body.user_agent)
    if reason == "client_blocked" and not matched_block and not unsupported:
        decision = "normal_subscription"
    elif response is not None:
        decision = "notice_200"
    else:
        decision = "http_error"
    # Token and commercial authorization errors happen before format selection.
    downstream = reason in ("device_limit", "hwid_required")
    rejected_by_format = unsupported and response is None and (
        downstream or (reason == "client_blocked" and not matched_block)
        or reason == "unsupported_client"
    )
    status = 406 if rejected_by_format else (
        200 if response is not None or decision == "normal_subscription" else http_status
    )
    return PolicyPreviewResult(
        decision=decision, status=status,
        matched_rule_id=rule.id if rule else None,
        language=language,
        preview_title=notice.title if notice else None,
        preview_lines=notice.lines if notice else [],
        response_headers=dict(response.headers) if response is not None else (
            {**rule.response_headers, "Cache-Control": "no-store"}
            if rule and rule.mode == "http_error" and rule.response_headers else {}
        ),
        effective_client_format=client_format,
        format_source=source,
        delivery_rule_pattern=delivery_pattern,
        wire_format=("links_base64" if reason == "unsupported_client" and client_format in (None, "block")
                     else client_format) if response is not None else None,
        note="Preview only: not a real entitlement check, VPN connection, or client refresh.",
    )
