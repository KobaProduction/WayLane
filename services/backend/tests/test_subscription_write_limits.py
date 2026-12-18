"""Frozen-clock conformance of the subscription write policy, without a database."""

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from app.subscription.adapters import write_policy
from app.subscription_display.domain import readable_duration, readable_size


class Rejection(Exception):
    pass


class FakeOperation:
    @staticmethod
    async def raise_error(*, message, code, db):
        raise Rejection(code, message)


NOW = datetime(2030, 1, 1, tzinfo=UTC)
DEFAULTS = {
    "max_users": None, "data_limit_min": None, "data_limit_max": None, "expire_min": None, "expire_max": None,
    "on_hold_timeout_min": None, "on_hold_timeout_max": None, "max_hwid_per_user": None, "min_hwid_per_user": None,
}


@pytest.mark.asyncio
@pytest.mark.parametrize(("limits", "draft", "expected"), [
    ({"data_limit_max": 1024}, {"data_limit": 0}, (400, f"Data limit cannot be unlimited; maximum is {readable_size(1024)}")),
    ({"data_limit_min": 1024}, {"data_limit": 100}, (400, f"Data limit must be at least {readable_size(1024)}")),
    ({"data_limit_max": 1024}, {"data_limit": 1025}, (400, f"Data limit cannot exceed {readable_size(1024)}")),
    ({"data_limit_min": 1024, "data_limit_max": 1024}, {"data_limit": 1024}, None),
    ({"data_limit_max": 1024}, {"require_finite_data_limit": False}, None),
    ({"expire_max": 60}, {}, (400, f"Expire cannot be unlimited; maximum is {readable_duration(60)} from now")),
    ({"expire_max": 60}, {"status": "on_hold"}, (400, f"On-hold duration cannot be unlimited; maximum is {readable_duration(60)}")),
    ({"expire_min": 10}, {"expire": NOW}, (400, f"Expire must be at least {readable_duration(10)} from now")),
    ({"expire_max": 60}, {"expire": NOW + timedelta(seconds=61)}, (400, f"Expire cannot exceed {readable_duration(60)} from now")),
    ({"expire_min": 10, "expire_max": 10}, {"expire": int(NOW.timestamp()) + 10}, None),
    ({"expire_min": 10}, {"on_hold_expire_duration": 7}, (400, f"On-hold duration must be at least {readable_duration(10)}")),
    ({"expire_max": 10}, {"status": "on_hold", "on_hold_expire_duration": 11},
     (400, f"On-hold duration cannot exceed {readable_duration(10)}")),
    ({"on_hold_timeout_max": 60}, {}, (400, f"On-hold timeout cannot be unlimited; maximum is {readable_duration(60)} from now")),
    ({"on_hold_timeout_min": 10}, {"on_hold_timeout": 9}, (400, f"On-hold timeout must be at least {readable_duration(10)}")),
    ({"on_hold_timeout_max": 60}, {"on_hold_timeout": 61}, (400, f"On-hold timeout cannot exceed {readable_duration(60)}")),
    ({"on_hold_timeout_max": 60}, {"require_finite_on_hold_timeout": False}, None),
    ({"max_hwid_per_user": 5}, {"hwid_limit": 0}, (400, "HWID limit cannot be unlimited; maximum is 5")),
    ({"min_hwid_per_user": 2}, {"hwid_limit": 1}, (400, "HWID limit must be at least 2")),
    ({"max_hwid_per_user": 5}, {"hwid_limit": 6}, (400, "HWID limit cannot exceed 5")),
    ({"max_hwid_per_user": 5}, {"require_finite_hwid_limit": False}, None),
    ({}, {"data_limit_reset_strategy": "day"}, (403, "Reset strategy is not allowed for your role")),
    ({}, {"data_limit_reset_strategy": "no_reset"}, None),
    ({}, {"next_plan": {}}, (403, "Next plan is not allowed for your role")),
    ({"max_users": 2, "data_limit_max": 5}, {"check_max_users": True}, (400, "Subscription limit reached (2)")),
    ({"max_users": 3}, {"check_max_users": True}, None),
    ({"max_users": 1}, {"check_max_users": False}, None),
])
async def test_quota_contract(monkeypatch, limits, draft, expected):
    admin = SimpleNamespace(is_owner=False, id=1, role=SimpleNamespace(
        features=SimpleNamespace(can_use_reset_strategy=False, can_use_next_plan=False)))
    lock, count = AsyncMock(), AsyncMock(return_value=2)
    monkeypatch.setattr(write_policy, "get_effective_limits", lambda _: SimpleNamespace(**(DEFAULTS | limits)))
    monkeypatch.setattr(write_policy, "lock_admin_quota_row", lock)
    monkeypatch.setattr(write_policy, "get_subscriptions_count_by_admin", count)
    policy = write_policy.SqlSubscriptionWritePolicy(FakeOperation.raise_error, read_hwid=AsyncMock())
    call = policy.enforce_limits(object(), admin, reference_time=NOW, **draft)
    if expected is None:
        await call
    else:
        with pytest.raises(Rejection) as rejection:
            await call
        assert rejection.value.args == expected
    assert lock.await_count == count.await_count == int(draft.get("check_max_users", False) and limits.get("max_users") is not None)
