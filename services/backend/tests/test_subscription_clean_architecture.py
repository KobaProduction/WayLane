from dataclasses import replace
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock, Mock

import pytest

from app.subscription.application.access import AccessService
from app.subscription.application.templates import MissingTemplate, TemplateState, remove_selected, toggle_selected
from app.subscription.application.usage_scope import UnknownUsageAdmin, UsageFilterForbidden, usage_admins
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
        "device_events": {"webhook_enabled": False, "allow_private_network": False},
        "commercial_access_webhook": {"enabled": False, "allow_private_network": False},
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
    service = AccessService(store, Mock(), lambda: True, publish)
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

    assert await AccessService(Store(), Mock(), lambda: False, publish).save(submitted) == submitted
    assert calls == ["committed", "refreshed"]


@pytest.mark.asyncio
async def test_usage_filter_preserves_own_scope_and_checks_peer_access_before_lookup():
    lookup = AsyncMock(return_value=False)
    def denied():
        return False

    assert await usage_admins(None, actor="a", all_subscriptions=False, may_read_admins=denied, admin_exists=lookup) == ["a"]
    with pytest.raises(UsageFilterForbidden):
        await usage_admins(["a", "b"], actor="a", all_subscriptions=False, may_read_admins=denied, admin_exists=lookup)
    lookup.assert_not_awaited()
    with pytest.raises(UnknownUsageAdmin):
        await usage_admins(["a", "b", "b"], actor="a", all_subscriptions=False, may_read_admins=lambda: True, admin_exists=lookup)
    lookup.assert_awaited_once_with("b")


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

@pytest.mark.asyncio
async def test_template_batch_refuses_missing_or_unauthorized_ids_before_any_write():
    store = AsyncMock()
    store.find_allowed.return_value = [TemplateState(1, "one", False)]
    for operation in (remove_selected, lambda repo, ids: toggle_selected(repo, ids, disabled=True)):
        with pytest.raises(MissingTemplate):
            await operation(store, [1, 2])
    store.delete.assert_not_awaited()
    store.set_disabled.assert_not_awaited()


@pytest.mark.asyncio
async def test_template_toggle_only_persists_transitions():
    store = AsyncMock()
    changed = TemplateState(2, "two", False)
    store.find_allowed.return_value = [TemplateState(1, "one", True), changed]
    assert await toggle_selected(store, [1, 2], disabled=True) == ["two"]
    store.set_disabled.assert_awaited_once_with([changed], disabled=True)
