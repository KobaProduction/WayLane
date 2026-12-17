"""Issue #582 analytics from original usage tables, without schema changes."""

from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.business_analytics.domain import InvalidReport, report_node_ids, report_subscription_ids, report_window
from app.db import Base, get_db
from app.db.models import Node, NodeSubscriptionUsage, NodeUsage, Subscription, SubscriptionHWID, SubscriptionUpdate
from app.models.admin import AdminDetails, AdminRoleData
from app.routers import business_analytics as analytics
from app.routers.authentication import get_current


@pytest.mark.asyncio
async def test_bidirectional_matrix_and_node_directional_history(tmp_path):
    engine = create_async_engine("sqlite+aiosqlite:///" + str(tmp_path / "usage.db"))
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    now = datetime.now(UTC).replace(minute=0, second=0, microsecond=0)
    start, end = now - timedelta(days=1), datetime.now(UTC) + timedelta(seconds=30)
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
    try:
        async with sessions() as db:
            ordinary = Subscription(uuid=uuid4(), proxy_settings={})
            bridge = Subscription(uuid=uuid4(), proxy_settings={})
            first = Node(
                name="DE",
                address="192.0.2.1",
                port=62050,
                api_port=62051,
                server_ca="stub",
                api_key="token",
                core_config_id=None,
            )
            second = Node(
                name="NL",
                address="192.0.2.2",
                port=62050,
                api_port=62051,
                server_ca="stub",
                api_key="token",
                core_config_id=None,
            )
            db.add_all([ordinary, bridge, first, second])
            await db.flush()
            db.add_all(
                [
                    NodeUsage(node_id=first.id, created_at=now, uplink=100, downlink=300),
                    NodeUsage(node_id=second.id, created_at=now, uplink=80, downlink=120),
                    NodeSubscriptionUsage(
                        node_id=first.id, subscription_uuid=ordinary.uuid, created_at=now, used_traffic=120
                    ),
                    NodeSubscriptionUsage(
                        node_id=second.id, subscription_uuid=ordinary.uuid, created_at=now, used_traffic=90
                    ),
                    NodeSubscriptionUsage(
                        node_id=first.id, subscription_uuid=bridge.uuid, created_at=now, used_traffic=700
                    ),
                    SubscriptionHWID(
                        subscription_uuid=ordinary.uuid,
                        hwid="example-synthetic",
                        device_os="Android",
                        os_version="15",
                        device_model="Demo",
                    ),
                    SubscriptionUpdate(
                        subscription_uuid=ordinary.uuid, user_agent="Happ/Test", ip="127.0.0.1", hwid="example-synthetic"
                    ),
                ]
            )
            await db.commit()

            both = await analytics.subscription_node_matrix(
                start=start,
                end=end,
                all_time=False,
                node_id=None,
                subscription_uuid=None,
                status=None,
                exclude_node_ids=None,
                exclude_subscription_uuids=None,
                db=db,
                _=None,
            )
            assert {(r["subscription_uuid"], r["node_name"], r["total_bytes"]) for r in both["rows"]} == {
                (str(ordinary.uuid), "DE", 120),
                (str(ordinary.uuid), "NL", 90),
                (str(bridge.uuid), "DE", 700),
            }
            assert both["direction_available"] is False
            assert all(
                "subscription_uuid" in row and "user_id" not in row and "username" not in row for row in both["rows"]
            )
            filtered = await analytics.subscription_node_matrix(
                start=start,
                end=end,
                all_time=False,
                node_id=first.id,
                subscription_uuid=None,
                status=None,
                exclude_node_ids=None,
                exclude_subscription_uuids=str(bridge.uuid),
                db=db,
                _=None,
            )
            assert len(filtered["rows"]) == 1
            assert filtered["rows"][0]["total_bytes"] == 120
            user_nodes = await analytics.subscription_node_matrix(
                start=start,
                end=end,
                all_time=False,
                node_id=None,
                subscription_uuid=ordinary.uuid,
                status=None,
                exclude_node_ids=None,
                exclude_subscription_uuids=None,
                db=db,
                _=None,
            )
            assert {r["node_name"] for r in user_nodes["rows"]} == {"DE", "NL"}
            lifetime = await analytics.subscription_node_matrix(
                start=None,
                end=None,
                all_time=True,
                node_id=None,
                subscription_uuid=None,
                status=None,
                exclude_node_ids=str(second.id),
                exclude_subscription_uuids=None,
                db=db,
                _=None,
            )
            assert {r["node_name"] for r in lifetime["rows"]} == {"DE"}

            history = await analytics.node_history(
                start=start,
                end=end,
                period="day",
                node_ids=None,
                exclude_node_ids=None,
                exclude_subscription_uuids=None,
                db=db,
                _=None,
            )
            assert history["direction_available"] is True and history["source"] == "node_usages"
            assert {(r["node_name"], r["upload"], r["download"]) for r in history["rows"]} == {
                ("DE", 100, 300),
                ("NL", 80, 120),
            }
            adjusted = await analytics.node_history(
                start=start,
                end=end,
                period="day",
                node_ids=None,
                exclude_node_ids=None,
                exclude_subscription_uuids=str(bridge.uuid),
                db=db,
                _=None,
            )
            assert adjusted["direction_available"] is False and adjusted["source"] == "node_subscription_usages"
            assert {(r["node_name"], r["total_bytes"]) for r in adjusted["rows"]} == {("DE", 120), ("NL", 90)}
            assert all(r["upload"] is None and r["download"] is None for r in adjusted["rows"])

            node_series = await analytics.subscription_node_traffic_series(
                start=start,
                end=end,
                period="day",
                node_id=first.id,
                subscription_uuid=None,
                exclude_node_ids=None,
                exclude_subscription_uuids=None,
                db=db,
                _=None,
            )
            assert {s["name"] for s in node_series["series"]} == {str(ordinary.uuid), str(bridge.uuid)}
            assert sum(row["total_bytes"] for row in node_series["rows"]) == 820
            user_series = await analytics.subscription_node_traffic_series(
                start=start,
                end=end,
                period="day",
                node_id=None,
                subscription_uuid=ordinary.uuid,
                exclude_node_ids=None,
                exclude_subscription_uuids=None,
                db=db,
                _=None,
            )
            assert {s["name"] for s in user_series["series"]} == {"DE", "NL"}
            assert sum(row["total_bytes"] for row in user_series["rows"]) == 210

            devices = await analytics.device_summary(start=start, end=end, db=db, _=None)
            assert devices["systems"] == [{"name": "Android", "count": 1}]
            assert devices["user_agents"] == [{"name": "Happ/Test", "count": 1}]
            catalog = await analytics.catalog(db=db, _=None)
            assert {n["name"] for n in catalog["nodes"]} == {"DE", "NL"}
            assert {item["uuid"] for item in catalog["subscriptions"]} == {str(ordinary.uuid), str(bridge.uuid)}
            assert "users" not in catalog
            assert all("id" not in item and "name" not in item for item in catalog["subscriptions"])
            assert devices["recent"][0]["subscription_uuid"] == str(ordinary.uuid)
    finally:
        await engine.dispose()


def test_range_and_ids_validation():
    now = datetime.now(UTC)

    def clock():
        return now
    with pytest.raises(InvalidReport) as exc:
        report_window(now - timedelta(days=367), now, clock)
    assert str(exc.value) == "Choose an increasing interval of up to 366 days"
    with pytest.raises(InvalidReport):
        report_window(now, now - timedelta(seconds=1), clock)
    with pytest.raises(InvalidReport):
        report_node_ids("0,123")
    with pytest.raises(InvalidReport):
        report_node_ids("1;DROP TABLE")
    assert report_node_ids("1,2,2") == {1, 2}
    good = uuid4()
    assert report_subscription_ids(str(good)) == {good}
    with pytest.raises(InvalidReport) as exc:
        report_subscription_ids("123,456")
    assert str(exc.value) == "Subscription UUID list is invalid"


@pytest.mark.asyncio
async def test_registered_reports_keep_owner_auth_and_window_error_priority(tmp_path):
    engine = create_async_engine("sqlite+aiosqlite:///" + str(tmp_path / "report-http.db"))
    sessions = async_sessionmaker(engine)
    app = FastAPI()
    app.include_router(analytics.router)

    async def session():
        async with sessions() as db:
            yield db

    app.dependency_overrides[get_db] = session
    url = "/api/business-analytics"
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://fixture") as http:
            app.dependency_overrides[get_current] = lambda: AdminDetails(username="report-fixture")
            for path in ("/catalog", "/matrix", "/nodes", "/devices", "/traffic-series"):
                reply = await http.get(url + path)
                assert reply.status_code == 403
                assert reply.json() == {"detail": "Only the owner can perform this action"}

            owner = AdminDetails(username="report-fixture", role=AdminRoleData(is_owner=True))
            app.dependency_overrides[get_current] = lambda: owner
            invalid_window = {"start": "2026-01-03T00:00:00", "end": "2026-01-02T00:00:00"}
            invalid = await http.get(url + "/matrix", params=invalid_window)
            assert invalid.status_code == 422 and invalid.json() == {"detail": "End date must include timezone"}

            all_time = {**invalid_window, "all_time": "true"}
            allowed = await http.get(url + "/matrix", params=all_time)
            assert allowed.status_code == 200 and allowed.json()["all_time"] is True
            invalid_status = await http.get(url + "/matrix", params={**all_time, "status": "unknown"})
            assert invalid_status.status_code == 422 and invalid_status.json() == {"detail": "Unknown subscription status"}

            no_subject = await http.get(url + "/traffic-series", params=invalid_window)
            assert no_subject.status_code == 422
            assert no_subject.json() == {"detail": "Select a subscription or node to see detailed history"}
            empty = await http.get(url + "/traffic-series", params={"node_id": 1})
            assert empty.status_code == 200
            assert empty.json() == {"series": [], "rows": [], "truncated": False, "direction_available": False}
    finally:
        await engine.dispose()


def test_business_analytics_routes_registered_and_owner_protected():
    from app.routers import routers

    # This project's FastAPI build uses deferred _IncludedRouter wrappers;
    # inspect the included routers and their own concrete route registry.
    assert analytics.router in routers
    paths = {getattr(route, "path", "") for route in analytics.router.routes}
    for suffix in ("/catalog", "/matrix", "/traffic-series", "/nodes", "/devices"):
        assert "/api/business-analytics" + suffix in paths
