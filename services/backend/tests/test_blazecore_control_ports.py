"""Generation, explicit retention and no-write rejection checks for the BlazeCore operator entry points."""

import asyncio
from unittest.mock import call, create_autospec

import pytest

from app.blazecore_control.application import BlazeControl
from app.blazecore_control.domain import DesiredChange, NodeCapabilities, ProfileChange, StateConflict
from app.blazecore_control.domain.release import BLAZE_CAPABILITY, BLAZE_MANAGEMENT_CAPABILITY, BLAZE_STABLE_IMAGE
from app.blazecore_control.ports import BlazeState
from tests.node_registry_fixture import node_http


def test_generation_and_retain_commit_under_one_state_port():
    async def run():
        state = create_autospec(BlazeState, instance=True)
        service = BlazeControl(state, "stable", 100)
        change = DesiredChange("n", 2, "deploy", "stable", True)
        state.lock_node.return_value = NodeCapabilities(True, True, False)
        state.desired.return_value = {"generation": 2, "runtime_status": "running"}
        with pytest.raises(StateConflict, match="Confirm BlazeCore stop"):
            await service.change_desired(change)
        state.write_desired.assert_not_awaited()
        state.reset_mock()
        state.desired.return_value = {"generation": 2, "runtime_status": "stopped"}
        assert (await service.change_desired(change))["generation"] == 3
        assert state.mock_calls == [
            call.lock_node("n"), call.desired("n", lock=True), call.write_desired(change, 3, exists=True),
            call.invalidate_billing("n"), call.retain_configuration("n", 3), call.commit(),
        ]

    asyncio.run(run())


def test_document_profiles_never_go_through_independent_tls_write():
    async def run():
        state = create_autospec(BlazeState, instance=True)
        control = BlazeControl(state, "stable", 100)
        state.lock_running.return_value = True
        state.supports_profiles.return_value = True
        state.lock_profile.return_value = {"revision": 4}
        state.has_document.return_value = True
        with pytest.raises(StateConflict, match="checked configuration operation"):
            await control.change_profile(ProfileChange("n", 3, 4, None, {}, None))
        state.reject_queued.assert_awaited_once_with("n", 3)
        state.certificate_revision.assert_not_awaited()
        state.write_profile.assert_not_awaited()
        state.commit.assert_not_awaited()

    asyncio.run(run())


def test_operator_queues_pinned_desired_state_over_http_without_a_running_node(tmp_path):
    async def run():
        async with node_http(tmp_path) as client:
            base = "/api/node-registry"
            reg = await client.post(f"{base}/classic")
            assert reg.status_code == 201
            node, token = reg.json()["node_uuid"], reg.json()["node_token"]
            path = f"{base}/nodes/{node}/blazecore"
            assert (await client.get(path)).json() == {"configured": False, "experimental": True, "generation": 0}
            change = {"action": "deploy", "image": BLAZE_STABLE_IMAGE, "expected_generation": 0}
            assert (await client.put(path, json=change)).status_code == 409
            seen = await client.post("/api/node-control/heartbeat", json={
                "node_uuid": node, "node_version": "fixture",
                "capabilities": [BLAZE_CAPABILITY, BLAZE_MANAGEMENT_CAPABILITY],
            }, headers={"x-node-secret": token})
            assert seen.status_code == 200
            assert (await client.put(path, json=change)).json() == {
                "generation": 1, "status": "pending", "experimental": True, "action": "deploy",
            }
            assert (await client.put(path, json=change)).status_code == 409
            assert (await client.get(path)).json()["generation"] == 1
            assert not (await client.get(path + "/profile")).json()["configured"]
            assert (await client.get(path + "/access")).json()["group_id"] is None
            assert (await client.put(path + "/access", json={"expected_generation": 1, "group_id": None})).status_code == 409

    asyncio.run(run())
