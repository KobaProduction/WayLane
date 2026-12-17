"""The registered analytics endpoints must not broaden subscription ownership."""

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from app.models.admin import AdminDetails, AdminRoleData
from app.models.admin_role import PermissionScope, RolePermissions
from app.operation import subscription_management as operations
from app.routers.authentication import get_current
from tests.api import app, client

ACTOR_ID = 173
PEER_ID = 174
ACTOR = "local-operator"
PEER = "local-peer"
ANALYTICS = "/api/subscriptions/analytics"


@pytest.fixture
def local_analytics(monkeypatch):
    usage = AsyncMock(wraps=operations.get_all_subscriptions_usages)
    counts = AsyncMock(wraps=operations.get_subscription_count_metric_stats)
    updates = AsyncMock(wraps=operations.get_subscriptions_agent_stats)
    lookup = AsyncMock(return_value=SimpleNamespace(id=PEER_ID))
    monkeypatch.setattr(operations, "get_all_subscriptions_usages", usage)
    monkeypatch.setattr(operations, "get_subscription_count_metric_stats", counts)
    monkeypatch.setattr(operations, "get_subscriptions_agent_stats", updates)
    monkeypatch.setattr(operations.SubscriptionManagementOperation, "get_validated_admin_by_id", lookup)

    def grants(subscription_scope, admin_scope=None):
        roles = {"subscriptions": {"read": {"scope": subscription_scope}}}
        if admin_scope is not None:
            roles["admins"] = {"read": {"scope": admin_scope}}
        actor = AdminDetails(
            id=ACTOR_ID, username=ACTOR, role=AdminRoleData(permissions=RolePermissions.model_validate(roles)),
        )

        async def current():
            return actor

        monkeypatch.setitem(app.dependency_overrides, get_current, current)

    return SimpleNamespace(usage=usage, counts=counts, updates=updates, lookup=lookup, grants=grants)


def analytics_request(route, **filters):
    end = datetime.now(UTC)
    return client.get(f"{ANALYTICS}/{route}", params={
        "start": (end - timedelta(hours=4)).isoformat(), "end": end.isoformat(), **filters,
    })


@pytest.mark.parametrize(
    ("subscription_scope", "admin_scope"),
    [
        (PermissionScope.OWN, PermissionScope.ALL),
        (PermissionScope.ALL, PermissionScope.OWN),
        (PermissionScope.OWN, PermissionScope.OWN),
    ],
)
def test_chart_denies_peer_before_admin_lookup_or_history_read(local_analytics, subscription_scope, admin_scope):
    local_analytics.grants(subscription_scope, admin_scope)
    response = analytics_request("client-updates", admin_id=PEER_ID)
    assert response.status_code == 403
    local_analytics.lookup.assert_not_awaited()
    local_analytics.updates.assert_not_awaited()


@pytest.mark.parametrize("owner", [{}, {"admin_id": ACTOR_ID}])
def test_chart_uses_implicit_and_explicit_self_scope(local_analytics, owner):
    local_analytics.grants(PermissionScope.OWN)
    response = analytics_request("client-updates", **owner)
    assert response.status_code == 200
    assert "segments" in response.json()
    local_analytics.lookup.assert_not_awaited()
    assert local_analytics.updates.await_args.kwargs["admin_id"] == ACTOR_ID


def test_chart_keeps_explicit_peer_filter_for_both_global_read_grants(local_analytics):
    local_analytics.grants(PermissionScope.ALL, PermissionScope.ALL)
    assert analytics_request("client-updates", admin_id=PEER_ID).status_code == 200
    local_analytics.lookup.assert_awaited_once()
    assert local_analytics.updates.await_args.kwargs["admin_id"] == PEER_ID


@pytest.mark.parametrize("route", ["usage", "counts/online"])
def test_name_aggregates_enforce_subscription_own_even_for_global_admin_reader(local_analytics, route):
    local_analytics.grants(PermissionScope.OWN, PermissionScope.ALL)
    response = analytics_request(route, admin=[ACTOR, PEER])
    assert response.status_code == 403
    local_analytics.usage.assert_not_awaited()
    local_analytics.counts.assert_not_awaited()


@pytest.mark.parametrize(("route", "query"), [("usage", "usage"), ("counts/online", "counts")])
@pytest.mark.parametrize(
    ("scope", "filters", "expected"),
    [
        (PermissionScope.OWN, {}, [ACTOR]),
        (PermissionScope.OWN, {"admin": [ACTOR]}, [ACTOR]),
        (PermissionScope.ALL, {}, None),
        (PermissionScope.ALL, {"admin": [PEER]}, [PEER]),
    ],
)
def test_name_aggregates_keep_authorized_filters(local_analytics, route, query, scope, filters, expected):
    local_analytics.grants(scope)
    response = analytics_request(route, **filters)
    assert response.status_code == 200
    assert getattr(local_analytics, query).await_args.kwargs["admins"] == expected
