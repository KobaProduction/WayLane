"""Admin-only access/response rules, evaluated for every subscription response.

The policy can change response representation or selectively deny supported
client families. It NEVER grants access denied by VPN Core.
"""
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import insert, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import get_db
from app.db.subscription_response_policy import subscription_response_policy
from app.models.admin import AdminDetails
from app.subscription.response_policy import (
    ResponsePolicy,
    client_language,
    evaluate_response,
    load_response_policy,
    matches_success_denial,
    matching_rule,
    notice_for_reason,
)

from .authentication import require_permission

router = APIRouter(prefix='/api/subscription-response-policies', tags=['Subscription Response Policies'])


class PolicySnapshot(BaseModel):
    revision: int = Field(ge=0)
    config: ResponsePolicy


class PolicyPreview(BaseModel):
    config: ResponsePolicy
    user_agent: str = Field(default='', max_length=512)
    accept: str = Field(default='*/*', max_length=512)
    accept_language: str = Field(default='ru', max_length=512)
    client_format: Literal[
        'auto', 'links', 'links_base64', 'clash', 'clash_meta',
        'xray', 'wireguard', 'sing_box', 'outline', 'other',
    ] = 'links_base64'
    reason: str = 'commercial_denied'


class PolicyPreviewResult(BaseModel):
    """One read-only view of native format selection and response presentation."""

    decision: Literal['normal_subscription', 'http_error', 'notice_200']
    status: int = Field(ge=100, le=599)
    matched_rule_id: str | None
    language: Literal['ru', 'en', 'fa', 'zh']
    preview_title: str | None
    preview_lines: list[str]
    response_headers: dict[str, str]
    effective_client_format: str | None
    format_source: Literal['native_rule', 'unmatched', 'explicit']
    delivery_rule_pattern: str | None
    wire_format: Literal['links', 'links_base64'] | None
    note: str


@router.get('', response_model=PolicySnapshot)
async def get_response_policies(
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission('settings', 'read')),
):
    config, revision = await load_response_policy(db)
    return PolicySnapshot(revision=revision, config=config)


@router.put('', response_model=PolicySnapshot)
async def save_response_policies(
    body: PolicySnapshot,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission('settings', 'update')),
):
    # The revision is a CAS, never a blind replacement. There is no force
    # endpoint because a second operator might have just changed denial rules.
    if body.revision == 0:
        try:
            await db.execute(insert(subscription_response_policy).values(
                id=1, revision=1, config=body.config.model_dump(mode='json'),
            ))
            await db.commit()
        except IntegrityError as exc:
            await db.rollback()
            raise HTTPException(409, 'Response policy changed; reload before saving') from exc
        return PolicySnapshot(revision=1, config=body.config)

    result = await db.execute(
        update(subscription_response_policy)
        .where(subscription_response_policy.c.id == 1,
               subscription_response_policy.c.revision == body.revision)
        .values(revision=body.revision + 1, config=body.config.model_dump(mode='json'))
    )
    if result.rowcount != 1:
        await db.rollback()
        raise HTTPException(409, 'Response policy changed; reload before saving')
    await db.commit()
    return PolicySnapshot(revision=body.revision + 1, config=body.config)


@router.post('/preview', response_model=PolicyPreviewResult)
async def preview_response_policy(
    body: PolicyPreview,
    _: AdminDetails = Depends(require_permission('settings', 'read')),
):
    # Preview uses provided unsaved rules, not a live subscriber token or a
    # privileged Core call. No public subscriber identity is available here.
    reason = body.reason
    if reason != 'client_blocked':
        from app.subscription.response_policy import ResponseRule
        ResponseRule(id='preview', name='preview', reason=reason)
    # The automatic route uses the native ordered SubRule matcher, not the
    # response-policy rule's User-Agent matcher. Preview must use the same
    # source as the public route rather than assume Base64 for every client.
    client_format = body.client_format if body.client_format not in ('auto', 'other') else None
    format_source = 'explicit'
    delivery_rule_pattern = None
    if body.client_format == 'auto':
        from app.operation.subscription import SubscriptionOperation
        from app.settings import subscription_settings

        try:
            subscription_config = await subscription_settings()
            delivery_rule = SubscriptionOperation.detect_client_rule(body.user_agent, subscription_config.rules)
        except Exception as exc:
            raise HTTPException(503, 'Subscription delivery settings unavailable for preview') from exc
        client_format = delivery_rule.target.value if delivery_rule is not None else None
        delivery_rule_pattern = delivery_rule.pattern if delivery_rule is not None else None
        format_source = 'native_rule' if delivery_rule is not None else 'unmatched'

    rule = matching_rule(body.config, body.user_agent, reason)
    base_http = {'invalid_link': 404, 'unsupported_client': 406, 'rate_limited': 429}.get(reason, 403)
    response = evaluate_response(
        body.config, reason=reason, user_agent=body.user_agent,
        accept=body.accept, language=body.accept_language,
        client_format=client_format,
    )
    notice = notice_for_reason(body.config, reason, client_language(body.accept_language))
    unsupported_delivery = body.client_format == 'auto' and client_format in (None, 'block')
    if reason == 'client_blocked' and not matches_success_denial(body.config, body.user_agent) and not unsupported_delivery:
        decision = 'normal_subscription'
    elif response is not None:
        decision = 'notice_200'
    else:
        decision = 'http_error'
    # Subscription/token validation and the client-block policy run before
    # the native format gate. Preserve their denial status (especially 404
    # invalid_link); only checks downstream of format selection become 406.
    downstream_reason = reason in (
        'device_limit', 'hwid_required', 'external_device_limit',
        'external_access_denied',
    ) or reason.startswith('external:')
    unsupported_before_admission = unsupported_delivery and (
        downstream_reason or (
            reason == 'client_blocked' and not matches_success_denial(body.config, body.user_agent)
        )
    )
    return {
        'decision': decision,
        'status': 406 if unsupported_before_admission else (
            200 if response is not None or decision == 'normal_subscription' else base_http
        ),
        'effective_client_format': client_format,
        'format_source': format_source,
        'delivery_rule_pattern': delivery_rule_pattern,
        'matched_rule_id': rule.id if rule else None,
        'language': client_language(body.accept_language),
        'preview_title': notice.title if rule is not None and notice is not None else None,
        'preview_lines': notice.lines if rule is not None and notice is not None else [],
        'response_headers': dict(response.headers) if response is not None else (
            {**rule.response_headers, 'Cache-Control': 'no-store'}
            if rule is not None and rule.mode == 'http_error' and rule.response_headers else {}
        ),
        'wire_format': client_format if response is not None else None,
        'note': 'Preview only: not a real entitlement check, VPN connection, or client refresh.',
    }
