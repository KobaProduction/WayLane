"""Check AWG admission order, generation fencing and key-safe HTTP projection."""

import asyncio
from unittest.mock import call, create_autospec

import pytest

from app.awg_control.application import AWGControl
from app.awg_control.domain import Change, Current, MissingConfiguration, StateConflict
from app.awg_control.ports import DesiredState
from app.core_runtime.adapters.keypair import generate_wireguard_keypair
from tests.node_registry_fixture import node_http

CAPS = frozenset({"awg.protobuf.binary"})


def service(state):
    return AWGControl(state, "endpoints", lambda config: bool(config and config.get("endpoint")))


def test_unapproved_or_incapable_node_does_not_read_sensitive_configuration():
    async def run():
        for caps in (None, frozenset()):
            state = create_autospec(DesiredState, instance=True)
            state.approved_capabilities.return_value = caps
            with pytest.raises(StateConflict, match="Approved Node"):
                await service(state).change(Change("id", "deploy", None, None))
            assert state.mock_calls == [call.lock(), call.approved_capabilities("id")]
    asyncio.run(run())


@pytest.mark.parametrize(("cmd", "previous", "exc", "reason"), [
    (Change("n", "stop", None, None), None, StateConflict, "must be deployed"),
    (Change("n", "deploy", None, None), None, MissingConfiguration, "configuration required"),
    (Change("n", "stop", 1, None), Current(2, "running", {}), StateConflict, "Reload current"),
    (Change("n", "stop", 2, None), Current(2, "pending", {}), StateConflict, "still pending"),
    (Change("n", "reconfigure", 2, {}), Current(2, "stopped", {}), StateConflict, "must be running"),
    (Change("n", "deploy", 2, {}), Current(2, "running", {}), StateConflict, "Stop AWG"),
    (Change("n", "stop", 2, None), Current(2, "running", {"endpoint": True}), StateConflict, "peer endpoints"),
])
def test_rejected_transition_never_enqueues(cmd, previous, exc, reason):
    async def run():
        state = create_autospec(DesiredState, instance=True)
        state.approved_capabilities.return_value = CAPS
        state.current.return_value = previous
        with pytest.raises(exc, match=reason):
            await service(state).change(cmd)
        state.persist.assert_not_awaited()
    asyncio.run(run())


def test_stop_retains_existing_profile_at_next_generation():
    async def run():
        state = create_autospec(DesiredState, instance=True)
        state.approved_capabilities.return_value = CAPS
        state.current.return_value = Current(3, "running", {"synthetic": True})
        assert await service(state).change(Change("n", "stop", 3, None)) == {
            "generation": 4, "status": "pending", "action": "stop",
        }
        state.persist.assert_awaited_once_with("n", "stop", 4, {"synthetic": True}, exists=True)
    asyncio.run(run())


def test_operator_http_status_never_returns_configuration_keys(tmp_path):
    async def run():
        async with node_http(tmp_path) as http:
            registered = (await http.post("/api/node-registry/classic")).json()
            node = registered["node_uuid"]
            url = f"/api/node-registry/nodes/{node}/awg"
            assert (await http.get(url)).json() == {"configured": False}
            deploy = {"action": "deploy"}
            assert (await http.put(url, json=deploy)).status_code == 409
            seen = await http.post("/api/node-control/heartbeat",
                                   json={"node_uuid": node, "node_version": "fixture",
                                         "capabilities": ["awg.protobuf.binary"]},
                                   headers={"x-node-secret": registered["node_token"]})
            assert seen.status_code == 200
            assert (await http.put(url, json=deploy)).status_code == 422
            private, _ = generate_wireguard_keypair()
            deploy["config"] = {"engine": "wireguard", "interface_name": "wg0", "private_key": private,
                                "listen_port": 51820, "address": ["10.0.0.1/24"], "peers": []}
            created = await http.put(url, json=deploy)
            assert created.status_code == 200, created.text
            assert created.json() == {"generation": 1, "status": "pending", "action": "deploy"}
            result = await http.get(url)
            assert set(result.json()) == {"configured", "generation", "applied_generation", "action", "status",
                                          "error_code", "reported_at"}
            assert result.json()["status"] == "pending" and private not in result.text
    asyncio.run(run())
