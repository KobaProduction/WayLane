from dataclasses import replace
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock

import pytest

from app.subscription.application.access import AccessService
from app.subscription.application.usage_scope import UsageFilterForbidden, usage_admins
from app.subscription.domain.access import (
    InvalidAccessConfiguration,
    SubscriptionAccessConflict,
    resolve_update,
    versioned,
)
from app.subscription.domain.account import enabled_status


def _config():
    return {
        "response_headers": {},
        "rules": [],
        "response_policy": {"common": {}, "rules": []},
    }


def test_revision_is_order_independent_and_hwid_none_keeps_current_data():
    config = _config()
    original = versioned(config, {"fallback_limit": 3})
    assert versioned(dict(reversed(list(config.items()))), original.hwid) == original
    assert resolve_update(original, replace(original, hwid=None)) == (original, False)
    with pytest.raises(SubscriptionAccessConflict):
        resolve_update(original, replace(original, etag="wrong"))


@pytest.mark.asyncio
async def test_nested_reserved_header_cannot_touch_store_or_publisher():
    config = _config()
    config["rules"] = [{"responses": [{"response_headers": {" NEW-URL ": "forbidden"}}]}]
    store, publish = AsyncMock(), AsyncMock()
    service = AccessService(store, publish)
    with pytest.raises(InvalidAccessConfiguration, match="new-url"):
        await service.save(versioned(config, {}))
    store.write.assert_not_awaited()
    publish.assert_not_awaited()


@pytest.mark.asyncio
async def test_changed_only_publishes_after_store_success():
    submitted = versioned(_config(), {})
    calls = []

    class Store:
        async def write(self, snapshot):
            calls.append("committed")
            return snapshot, True

    async def publish():
        calls.append("refreshed")

    assert await AccessService(Store(), publish).save(submitted) == submitted
    assert calls == ["committed", "refreshed"]


def test_usage_filter_never_extends_own_subscription_scope():
    assert usage_admins(None, actor="a", all_subscriptions=False) == ["a"]
    assert usage_admins(["a", "a"], actor="a", all_subscriptions=False) == ["a"]
    assert usage_admins(None, actor="a", all_subscriptions=True) is None
    assert usage_admins(["a", "b", "b"], actor="a", all_subscriptions=True) == ["a", "b"]
    with pytest.raises(UsageFilterForbidden):
        usage_admins(["a", "b"], actor="a", all_subscriptions=False)


def test_account_reenable_uses_expiry_then_quota_then_hold():
    now = datetime.now(UTC)
    values = {"now": now, "expires": now, "quota": 2, "used": 2, "hold_seconds": 0}
    assert enabled_status(**values) == "expired"
    values["expires"] += timedelta(seconds=1)
    assert enabled_status(**values) == "limited"
    values["quota"] = 0
    assert enabled_status(**values) == "on_hold"
    values["hold_seconds"] = None
    assert enabled_status(**values) == "active"
