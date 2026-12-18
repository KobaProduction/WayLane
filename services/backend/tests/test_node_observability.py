"""The same read-model contract is exercised with a fake clock and over an ASGI/SQLite transport."""

import asyncio
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import create_autospec
from uuid import uuid4

import pytest

from app.db.node_machine_metrics import read_machine_metrics
from app.node_observability.application import NodeReports
from app.node_observability.domain import InvalidScope, WindowTooLarge
from app.node_observability.ports import Observations
from app.routers import node_enrollment_http
from tests.node_registry_fixture import node_http


def test_summary_edges_are_deterministic_and_do_not_present_cumulative_bytes_as_speed():
    async def run():
        now = datetime(2026, 5, 1, tzinfo=UTC)
        store = create_autospec(Observations, instance=True)
        service = NodeReports(store, lambda: now, assignment_available=lambda _row, _now: False)
        reg = {"display_name": "A", "status": "approved", "last_seen_at": (now - timedelta(seconds=90)).replace(tzinfo=None),
               "machine_metrics": {"uptime_seconds": 10, "internal_only": "private"}}
        store.registrations.return_value = [{**reg, "node_uuid": "a"}, {**reg, "node_uuid": "b", "status": "pending"},
                                          {**reg, "node_uuid": "c", "last_seen_at": now - timedelta(seconds=91)}]
        store.counters.return_value = [{"node_uuid": "a", "total_uplink": 2**53, "total_downlink": 10},
                                       {"node_uuid": "a", "total_uplink": 2, "total_downlink": 1}]
        store.xray_billing_enabled.return_value = True
        result = await service.summary()
        assert result["billing_authoritative"] is False and result["billing_enabled"] is True
        assert result["registered_nodes"] == 3 and result["fresh_wss_nodes"] == 1
        a, b, c = result["nodes"]
        assert a["total_uplink"] == str(2**53 + 2) and a["total_downlink"] == "11" and a["wss_fresh"]
        assert not b["wss_fresh"] and not c["wss_fresh"] and b["total_downlink"] == "0"
        assert a["last_seen_at"].tzinfo == UTC and "internal_only" not in a
        assert a["machine_metrics_received_at"] is None
        store.registrations.return_value = [{}] * 513
        store.counters.reset_mock()
        with pytest.raises(WindowTooLarge):
            await service.summary()
        store.counters.assert_not_awaited()

    asyncio.run(run())


def test_old_and_malformed_machine_receipt_metadata_is_unknown():
    assert read_machine_metrics({"cpu_logical_count": 8}) == ({"cpu_logical_count": 8}, None)
    for invalid in ("2026-12-18T12:00:00", "bad-clock", 123):
        metrics, stamp = read_machine_metrics({"cpu_logical_count": 8, "_panel_received_at": invalid})
        assert metrics == {"cpu_logical_count": 8} and stamp is None


@pytest.mark.asyncio
async def test_http_missing_machine_packet_does_not_refresh_last_machine_receipt(tmp_path, monkeypatch):
    now = datetime(2026, 12, 18, 8, tzinfo=UTC)
    monkeypatch.setattr(node_enrollment_http, "datetime", SimpleNamespace(now=lambda _tz: now))
    base = "/api/node-registry"
    async with node_http(tmp_path) as client:
        created = await client.post(f"{base}/classic")
        assert created.status_code == 201
        created = created.json()
        payload = {"node_uuid": created["node_uuid"], "node_version": "test-version"}
        headers = {"x-node-secret": created["node_token"]}

        async def heartbeat(**fields):
            response = await client.post("/api/node-control/heartbeat", json={**payload, **fields}, headers=headers)
            assert response.status_code == 200
            report = await client.get(f"{base}/analytics/summary")
            assert report.status_code == 200
            return report.json()["nodes"][0]

        before = await heartbeat()
        assert before["cpu_logical_count"] is None and before["machine_metrics_received_at"] is None
        now += timedelta(seconds=10)
        packet = {"scope": "agent-runtime", "hostname": "fixture", "os": "linux", "arch": "amd64",
                  "cpu_logical_count": 4, "memory_total_bytes": 2048, "memory_available_bytes": 0,
                  "disk_total_bytes": 0, "disk_free_bytes": 0, "load_1": 0, "uptime_seconds": 30}
        measured = await heartbeat(machine_metrics=packet)
        assert datetime.fromisoformat(measured["machine_metrics_received_at"]) == now
        assert measured["memory_available_bytes"] == 0
        now += timedelta(seconds=17)
        only_link = await heartbeat()
        assert datetime.fromisoformat(only_link["last_seen_at"]) == now
        assert only_link["machine_metrics_received_at"] == measured["machine_metrics_received_at"]
        assert only_link["memory_available_bytes"] == 0
        registration = (await client.get(f"{base}/nodes")).json()["nodes"][0]
        assert registration["machine_metrics"] == packet

        now += timedelta(seconds=10)
        refreshed = await heartbeat(machine_metrics={**packet, "memory_available_bytes": 512})
        assert datetime.fromisoformat(refreshed["machine_metrics_received_at"]) == now
        assert refreshed["memory_available_bytes"] == 512


def test_read_port_never_receives_unbounded_ranges_or_unsanitized_assignment_results():
    async def run():
        store = create_autospec(Observations, instance=True)
        service = NodeReports(store, lambda: datetime(2026, 5, 1, tzinfo=UTC),
                              assignment_available=lambda _row, _now: True)
        with pytest.raises(InvalidScope):
            await service.hours(None, None, 91)
        store.hours.assert_not_awaited()
        store.assignments.return_value = [{"node_uuid": "n", "display_name": "N", "registration_status": "approved",
            "runtime_status": "running", "generation": 2, "applied_generation": 1,
            "config": {"outbounds": [{"tag": "z", "private_key": "do-not-export"}, {"tag": "a"}, {"tag": "z"}]}}]
        result = (await service.assignments(2))["assignments"][0]
        assert result["outbound_tags"] == ["a", "z"] and result["latency_supported"] is False
        assert result["apply_available"] is True
        assert "config" not in result and "do-not-export" not in str(result)

    asyncio.run(run())


def test_operator_can_read_all_six_reports_over_real_local_http_contract(tmp_path):
    async def run():
        async with node_http(tmp_path) as client:
            base = "/api/node-registry"
            node = str(uuid4())
            assert (await client.get(f"{base}/cores/1/assignments")).json() == {"assignments": []}
            assert (await client.get(f"{base}/cores/0/assignments")).status_code == 422
            assert (await client.get(f"{base}/nodes/{node}/events")).status_code == 404
            assert (await client.get(f"{base}/nodes/{node}/events?limit=501")).status_code == 422
            assert (await client.get(f"{base}/analytics/summary")).json()["registered_nodes"] == 0
            assert (await client.get(f"{base}/analytics/usage/hours?days=1")).json()["rows"] == []
            assert (await client.get(f"{base}/analytics/usage/hours?days=91")).status_code == 422
            assert (await client.get(f"{base}/nodes/{node}/xray/usage")).json()["samples"] == []
            assert (await client.get(f"{base}/nodes/{node}/blazecore/usage")).json()["items"] == []
            assert (await client.get(f"{base}/nodes/{node}/blazecore/usage?offset=100001")).status_code == 422

    asyncio.run(run())
