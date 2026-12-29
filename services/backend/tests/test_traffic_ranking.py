"""Owner-only, synthetic API verification for #32; no real user data or network."""

from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
import pytest_asyncio
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import insert
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.db import Base, get_db
from app.db.models import Subscription, node_agent_registrations, node_agent_xray_usage_hours
from app.models.admin import AdminDetails, AdminRoleData
from app.routers import business_analytics
from app.routers.authentication import get_current
from app.traffic_ranking.domain import Window, incomplete_period
from tests.database import isolated_engine

START = datetime(2026, 1, 1, 20, tzinfo=UTC)
H = timedelta(hours=1)
URL = "/api/business-analytics/traffic-ranking"
PERIOD = {"start": START.isoformat(), "end": (START + 4 * H).isoformat()}
A, B, DELETED = [UUID(int=key) for key in (1, 2, 3)]
N1, N2 = [str(UUID(int=key)) for key in (101, 102)]
BIG = 2**53 + 3


async def seed(db):
    db.add_all([Subscription(uuid=A, proxy_settings={}, note="  Synthetic subscription  "), Subscription(uuid=B, status="on_hold", proxy_settings={})])
    values = {"secret_hash": "not-a-key", "agent_version": "test", "capabilities": {}, "created_at": START}
    await db.execute(
        insert(node_agent_registrations),
        [
            dict(values, node_uuid=N1, display_name="A", status="approved"),
            dict(values, node_uuid=N2, display_name="B", status="revoked"),
        ],
    )
    await db.flush()
    measurements = [
        (N1, A, -1, 300, 100),
        (N1, A, 0, 3, 5),
        (N2, A, 1, 6, 1),
        (N1, B, 0, 10, 5),
        (N1, DELETED, 1, 0, 0),
        (N2, B, 4, BIG, 1),
    ]
    await db.execute(
        insert(node_agent_xray_usage_hours),
        [
            {"node_uuid": n, "subscription_uuid": s, "bucket_start": START + i * H, "uplink": up, "downlink": down}
            for n, s, i, up, down in measurements
        ],
    )
    await db.commit()


@pytest_asyncio.fixture
async def api(tmp_path):
    engine = isolated_engine()
    sessions = async_sessionmaker(engine)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    async with sessions() as db:
        await seed(db)

    async def session():
        async with sessions() as db:
            yield db

    app = FastAPI()
    app.include_router(business_analytics.router)
    app.dependency_overrides[get_db] = session
    app.dependency_overrides[get_current] = lambda: AdminDetails(username="fixture", role=AdminRoleData(is_owner=True))
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://fixture") as client:
            yield client, app
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_local_days_split_at_browser_midnight_without_changing_totals(api):
    daily = await ranking(api, timezone="Europe/Moscow")
    assert [b["total_bytes"] for b in daily["buckets"]] == ["23", "7"]
    assert [datetime.fromisoformat(b["period_start"]) for b in daily["buckets"]] == [START - 23 * H, START + H]
    assert daily["total_bytes"] == "30"
    hourly = await ranking(api, timezone="Europe/Moscow", period="hour")
    assert hourly == await ranking(api, period="hour")
    response = await api[0].get(URL, params={**PERIOD, "timezone": "../bad"})
    assert response.status_code == 422


@pytest.mark.asyncio
@pytest.mark.parametrize(("start", "hours"), [("2026-03-07T05:00:00Z", 23), ("2026-10-31T04:00:00Z", 25)])
async def test_local_day_duration_across_clock_changes(tmp_path, start, hours):
    from zoneinfo import ZoneInfo

    from sqlalchemy import func, select

    from app.db.report_calendar import local_day_bucket

    zone = ZoneInfo("America/New_York")
    begin = datetime.fromisoformat(start)
    midnight = begin + 24 * H
    finish = midnight + hours * H
    end = finish + 24 * H
    engine = isolated_engine()
    table = node_agent_xray_usage_hours
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
        await conn.execute(insert(node_agent_registrations).values(
            node_uuid=N1, display_name="A", status="approved", secret_hash="fixture",
            agent_version="test", capabilities={}, created_at=START,
        ))
        await conn.execute(insert(table), [
            {"node_uuid": N1, "subscription_uuid": A, "bucket_start": begin + i * H, "uplink": 1, "downlink": 2}
            for i in range(48 + hours)
        ])
        day = local_day_bucket("postgresql", table.c.bucket_start, begin, end, zone)
        rows = (await conn.execute(select(day, func.count()).group_by(day).order_by(day))).all()
    await engine.dispose()
    assert [count for _, count in rows] == [24, hours, 24]
    assert [key.astimezone(UTC) for key, _ in rows] == [begin, midnight, finish]
    assert not incomplete_period(midnight, "day", Window(midnight, finish), finish, zone)
    assert incomplete_period(midnight, "day", Window(midnight, finish), finish - H, zone)


async def ranking(api, **params):
    response = await api[0].get(URL, params={**PERIOD, **params})
    assert response.status_code == 200, response.text
    return response.json()


@pytest.mark.asyncio
async def test_rank_before_paging_and_exact_coverage(api):
    first = await ranking(api, period="hour", limit=1)
    assert (first["rows"][0]["id"], first["rows"][0]["status"]) == (str(A), "active")
    assert first["rows"][0]["name"] == "Synthetic subscription"
    assert (first["total_groups"], first["total_upload"], first["total_download"], first["total_bytes"]) == (
        3,
        "19",
        "11",
        "30",
    )
    assert first["sample_count"] == 4 and first["has_more"]
    assert (first["coverage_start"], first["coverage_end"]) == ("2026-01-01T20:00:00Z", "2026-01-01T22:00:00Z")
    assert [(r["upload"], r["download"], r["sample_count"]) for r in first["buckets"]] == [
        ("13", "10", 2),
        ("6", "1", 2),
    ]
    assert not any(b["incomplete"] for b in first["buckets"])
    assert [r["id"] for r in (await ranking(api, sort="upload", limit=1))["rows"]] == [str(B)]
    assert [r["id"] for r in (await ranking(api, sort="download", limit=1))["rows"]] == [str(A)]
    beyond = await ranking(api, limit=1, offset=4)
    assert beyond["rows"] == [] and not beyond["has_more"] and beyond["total_groups"] == 3
    assert (await ranking(api))["buckets"][0]["incomplete"]  # custom range cuts the day at 20:00


@pytest.mark.asyncio
async def test_both_pivots_status_exclusions_and_unknown_identity(api):
    nodes = await ranking(api, group_by="node", subscription_uuid=str(A))
    assert [(r["name"], r["total_bytes"], r["status"]) for r in nodes["rows"]] == [("A", "8", None), ("B", "7", None)]
    users = await ranking(api, group_by="subscription", node_uuid=N1)
    assert [r["id"] for r in users["rows"]] == list(map(str, (B, A, DELETED)))
    removed = users["rows"][-1]
    assert (removed["name"], removed["status"], removed["total_bytes"], removed["sample_count"]) == (
        str(DELETED),
        None,
        "0",
        1,
    )
    filtered = await ranking(api, status="on_hold", exclude_node_uuids=N2)
    assert [r["id"] for r in filtered["rows"]] == [str(B)]
    zero = await ranking(api, node_uuid=N1, exclude_subscription_uuids=f"{A},{B}")
    assert (zero["total_bytes"], zero["sample_count"], zero["buckets"][0]["sample_count"]) == ("0", 1, 1)
    empty = await ranking(api, node_uuid=N2, status="on_hold")
    assert (empty["total_bytes"], empty["sample_count"], empty["coverage_start"], empty["buckets"]) == (
        "0",
        0,
        None,
        [],
    )


@pytest.mark.asyncio
async def test_all_time_precise_counters_and_filters(api):
    response = await api[0].get(URL, params={"all_time": "true", "subscription_uuid": str(B)})
    assert response.status_code == 200
    value = response.json()
    assert value["total_upload"] == str(BIG + 10) and value["total_bytes"] == str(BIG + 16)
    assert value["buckets"] == [] and value["start"] is None and value["end"] is None
    assert value["direction_available"] and not value["billing_authoritative"]
    assert value["granularity"] == "observation_utc_hour" and value["source"] == "node_subscription_usage_hours"
    localized = await ranking(api, start="2026-01-01T15:00:00-05:00")
    assert localized["total_bytes"] == "30" and localized["start"] == "2026-01-01T20:00:00Z"


@pytest.mark.asyncio
async def test_bounds_and_owner_gate(api):
    http, app = api
    invalid_params = [
        {"start": "2026-01-01T20:30:00Z"},
        {"start": "2026-01-01T20:00:00"},
        {"all_time": "true"},
        {"end": START.isoformat()},
        {"start": "2020-01-01T00:00:00Z"},
        {"period": "second"},
        {"exclude_node_uuids": "123"},
        {"exclude_subscription_uuids": ",".join([str(A)] * 201)},
        {"status": "pending"},
        {"limit": 101},
        {"offset": -1},
    ]
    for params in invalid_params:
        response = await http.get(URL, params={**PERIOD, **params})
        assert response.status_code == 422, params
    app.dependency_overrides[get_current] = lambda: AdminDetails(username="not-owner")
    assert (await http.get(URL, params=PERIOD)).status_code == 403
    del app.dependency_overrides[get_current]
    assert (await http.get(URL, params=PERIOD)).status_code == 401


@pytest.mark.asyncio
async def test_tunnel_usage_is_scoped_and_excludes_device_identifiers(api):
    from app.db.models import SubscriptionHWID, node_agent_blazecore_peer_hours as hours
    from app.db.tunnel_identity import tunnel_device_id

    http, app = api
    async for db in app.dependency_overrides[get_db]():
        device = SubscriptionHWID(subscription_uuid=A, hwid="private-serial", device_model="Laptop")
        device.created_at = START
        db.add(device)
        await db.flush()
        for i, (node, subject, hour) in enumerate([(N1, A, 0), (N1, A, 1), (N2, A, 0), (N1, B, 0), (N1, A, 4)]):
            await db.execute(insert(hours).values(
                node_uuid=node, subscription_uuid=subject, bucket_start=START + H * hour,
                peer_id="a" * 32 if subject == A else "b" * 32, config_id=N1, inbound_tag="tunnel",
                device_id=tunnel_device_id(subject, device.id, device.created_at).hex, uplink=i + 1, downlink=13,
            ))
        await db.commit()
    params = {**PERIOD, "node_uuid": N1, "subscription_uuid": str(A)}
    url = "/api/business-analytics/tunnel-usage"
    response = await http.get(url, params=params)
    assert response.status_code == 200 and "private-serial" not in response.text
    row, = response.json()["rows"]
    assert (row["device"], row["inbound"], row["upload"], row["download"]) == ("Laptop", "tunnel", "3", "26")
    report = await ranking(api, node_uuid=N1, subscription_uuid=str(A), peer_id=row["peer_id"], period="hour")
    assert report["rows"][0]["has_peers"] and report["total_bytes"] == "29"
    assert [point["total_bytes"] for point in report["buckets"]] == ["14", "15"]
    assert (await ranking(api, node_uuid=N1, subscription_uuid=str(A), peer_id="b" * 32))["sample_count"] == 0
    assert (await http.get(URL, params={**PERIOD, "peer_id": row["peer_id"]})).status_code == 422
    all_time = await http.get(url, params={"node_uuid": N1, "subscription_uuid": str(A), "all_time": True})
    assert all_time.json()["rows"][0]["upload"] == "8"
    app.dependency_overrides[get_current] = lambda: AdminDetails(username="not-owner")
    assert (await http.get(url, params=params)).status_code == 403


@pytest.mark.asyncio
async def test_device_traffic_counts_only_registered_peers_across_nodes(api):
    from app.db.models import SubscriptionHWID, node_agent_blazecore_peer_hours as hours
    from app.db.tunnel_identity import tunnel_device_id
    from app.routers import subscriptions

    http, app = api
    app.include_router(subscriptions.router)
    async for db in app.dependency_overrides[get_db]():
        laptop = SubscriptionHWID(subscription_uuid=A, hwid="laptop", device_model="Laptop")
        laptop.created_at = START + timedelta(minutes=5)
        db.add_all([laptop, SubscriptionHWID(subscription_uuid=A, hwid="phone")])
        await db.flush()
        for node, subject, hour, peer in [(N1, A, 0, "a"), (N2, A, 0, "a"), (N1, A, 1, "b"),
                                          (N1, A, 0, "c"), (N1, B, 0, "d")]:
            await db.execute(insert(hours).values(
                node_uuid=node, subscription_uuid=subject, bucket_start=START + H * hour,
                peer_id=peer * 32, config_id=N1, inbound_tag=peer,
                device_id=tunnel_device_id(A, laptop.id, START if peer == "c" else laptop.created_at).hex, uplink=BIG, downlink=13,
            ))
        await db.commit()
    url = f"/api/subscriptions/{A}/devices"
    response = await http.get(url)
    assert response.status_code == 200, response.text
    rows = {item["hwid"]: item for item in response.json()["devices"]}
    assert rows["laptop"]["tunnel_traffic"] == {"upload": str(3 * BIG), "download": "39", "peers": 2}
    assert rows["phone"]["tunnel_traffic"] is None
    assert "id" not in rows["laptop"]
    peers = await http.get("/api/business-analytics/tunnel-usage", params={
        "node_uuid": N1, "subscription_uuid": str(A), "all_time": True,
    })
    labels = {item["inbound"]: item["device"] for item in peers.json()["rows"]}
    assert labels == {"a": "Laptop", "b": "Laptop", "c": None}
    app.dependency_overrides[get_current] = lambda: AdminDetails(username="unprivileged")
    assert (await http.get(url)).status_code in (403, 404)


def test_partial_current_period_excluded_from_comparison():
    midnight = START.replace(hour=0)
    window = Window(midnight, midnight + 24 * H)
    assert incomplete_period(midnight, "day", window, midnight + 18 * H)
    assert not incomplete_period(midnight, "day", window, midnight + 24 * H)
