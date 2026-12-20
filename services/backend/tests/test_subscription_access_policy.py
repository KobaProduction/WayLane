"""A signed subscription link must never override the current provider access state."""

import asyncio
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi import HTTPException

from app.db.models import SubscriptionStatus
from app.operator_context.adapters import BaseOperation, OperatorType


@pytest.mark.parametrize(
    ("status", "is_expired", "is_limited", "allowed"),
    [
        (SubscriptionStatus.active, False, False, True),
        (SubscriptionStatus.on_hold, False, False, True),
        (SubscriptionStatus.disabled, False, False, False),
        (SubscriptionStatus.expired, False, False, False),
        (SubscriptionStatus.limited, False, False, False),
        (SubscriptionStatus.active, True, False, False),
        (SubscriptionStatus.active, False, True, False),
    ],
)
def test_subscription_access_uses_current_provider_state(monkeypatch, status, is_expired, is_limited, allowed):
    subscription_uuid = uuid4()

    async def verified_token(_db, _token):
        return SimpleNamespace(uuid=subscription_uuid, entitlement="active", entitlement_revision=0, policy_revision=0)

    async def lookup_user(_session, _id, **_kwargs):
        return SimpleNamespace(
            uuid=subscription_uuid,
            status=status,
            payment_required=False,
            is_expired=is_expired,
            is_limited=is_limited,
            created_at=datetime.now(UTC) - timedelta(days=2),
            sub_revoked_at=None,
        )

    monkeypatch.setattr("app.operator_context.adapters.subscription_from_token", verified_token)
    monkeypatch.setattr("app.operator_context.adapters.get_subscription_by_uuid", lookup_user)
    operation = BaseOperation(OperatorType.API)

    async def exercise():
        return await operation.get_validated_sub(None, "otherwise-valid-signed-token")

    if allowed:
        assert asyncio.run(exercise()).status is status
    else:
        with pytest.raises(HTTPException) as exc_info:
            asyncio.run(exercise())
        assert exc_info.value.status_code == 403
