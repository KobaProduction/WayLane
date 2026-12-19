"""Check controller orchestration, not a live Xray node or deployment."""

import asyncio
from unittest.mock import call, create_autospec

import pytest

from app.xray_control.application import XrayControl
from app.xray_control.domain import Change, Current, Deploy, Node, Queued, SavedProfile, StateConflict
from app.xray_control.ports import ControlState, ProfileGuard


def fixture():
    state = create_autospec(ControlState, instance=True)
    state.node.return_value = Node(True, True)
    state.write_and_commit.return_value = True
    guard = create_autospec(ProfileGuard, instance=True)
    return state, guard, XrayControl(state, guard, "default")


def test_saved_profile_is_fenced_before_configuration_read_and_write():
    async def run():
        state, guard, service = fixture()
        state.current.return_value = Current(3, "running", "old", {}, "region", 2)
        with pytest.raises(StateConflict, match="generation changed"):
            await service.deploy(Deploy("n", 4, 2, None))
        assert state.mock_calls == [call.begin(), call.node("n"), call.current("n", row_lock=True)]
        guard.saved.assert_not_awaited()
        state.write_and_commit.assert_not_awaited()

    asyncio.run(run())


def test_unadvertised_binary_control_does_not_read_saved_profile():
    async def run():
        state, guard, service = fixture()
        state.node.return_value = Node(True, False)
        with pytest.raises(StateConflict, match="does not advertise"):
            await service.deploy(Deploy("n", 4, 0, None))
        state.current.assert_not_awaited()
        guard.saved.assert_not_awaited()
        state.write_and_commit.assert_not_awaited()

    asyncio.run(run())


def test_deploy_saves_only_validated_public_document_and_keeps_region_and_pin():
    async def run():
        state, guard, service = fixture()
        public = {"inbounds": [], "outbounds": []}
        guard.saved.return_value = SavedProfile(7, "saved", public, None)
        state.current.return_value = Current(3, "running", "old", {}, "region", 2)
        request = Deploy("n", 7, 3, None)
        assert await service.deploy(request) == {
            "status": "pending", "action": "deploy", "generation": 4,
            "source_core_id": 7, "source_core_name": "saved",
        }
        guard.saved.assert_awaited_once_with(request)
        state.write_and_commit.assert_awaited_once_with(
            "n", Queued(4, "deploy", "old", public, "region", 7), expected_generation=3,
        )

    asyncio.run(run())


def test_raw_config_detaches_saved_profile_while_restart_reuses_it():
    async def run():
        state, guard, service = fixture()
        config = {"inbounds": [], "outbounds": []}
        state.current.return_value = Current(3, "running", "old", config, "region", 2)
        await service.change(Change("n", "restart", None, None, None))
        state.write_and_commit.assert_awaited_once_with(
            "n", Queued(4, "restart", "old", config, "region", 2, preserve_document=True), expected_generation=3,
        )
        guard.raw.assert_not_awaited()
        state.write_and_commit.reset_mock()
        await service.change(Change("n", "update", None, "new", config, ""))
        guard.raw.assert_awaited_once_with("n", config)
        state.write_and_commit.assert_awaited_once_with(
            "n", Queued(4, "update", "new", config, "", None), expected_generation=3,
        )

    asyncio.run(run())


def test_stale_live_change_never_validates_or_queues_untrusted_settings():
    async def run():
        state, guard, service = fixture()
        state.current.return_value = Current(3, "running", "old", {}, None, None)
        with pytest.raises(StateConflict, match="Reload current"):
            await service.change(Change("n", "reconfigure", 2, None, {}))
        guard.raw.assert_not_awaited()
        state.write_and_commit.assert_not_awaited()

    asyncio.run(run())
