"""Drive the checked-apply application using only its in-memory ports."""

import asyncio
from unittest.mock import create_autospec
from uuid import uuid4

import pytest

from app.blazecore_apply.application import CertificateRenewal, CheckedApply, assign_saved
from app.blazecore_apply.domain import ApplyConflict, InvalidAssignment, RevisionKey
from app.blazecore_apply.ports import AssignmentTarget, CertificateStore, PlanStore, ProfileStore


def test_preflight_validates_then_persists_one_candidate_and_confirmation_is_transactional():
    async def run():
        plans, profiles = create_autospec(PlanStore, instance=True), create_autospec(ProfileStore, instance=True)
        profiles.lock_running.return_value = True
        profiles.active.return_value = None
        profiles.protected_legacy.return_value = False
        profiles.targets.return_value = [{"node_uuid": "n", "profile_revision": 8, "generation": 4}]
        source = {"revision": 3}
        profiles.source.return_value = source
        profiles.is_modern.return_value = True
        profiles.entries.return_value = ["rule"]
        profiles.candidate.return_value = {"compiled": []}
        plans.has_queued.return_value = False
        key = RevisionKey("n", "cfg", 4, 8, 3)
        apply = CheckedApply(plans, profiles, clock=lambda: 1000, new_operation=lambda: "op", allowed_errors=set())
        assert await apply.prepare(key, None) == {"operation_id": "op", "status": "checking"}
        plans.replace_preview.assert_awaited_once_with(key, "op", 1120, None, {"compiled": []})
        plans.queue.assert_not_awaited()
        plans.lock_ready.return_value = {"receipt": {}}
        plans.candidate_matches.return_value = False
        with pytest.raises(ApplyConflict, match="candidate changed"):
            await apply.consume(key, "op", None, ["rule"])
        plans.queue.assert_not_awaited()
        profiles.remember_active.assert_not_awaited()
        plans.candidate_matches.return_value = True
        assert await apply.consume(key, "op", None, ["rule"]) == 3
        plans.queue.assert_awaited_once_with("op")
        profiles.remember_active.assert_awaited_once_with(None)

    asyncio.run(run())


def test_swap_inventory_is_bounded_and_never_stores_a_partial_oversized_plan():
    async def run():
        plans = create_autospec(PlanStore, instance=True)
        apply = CheckedApply(plans, create_autospec(ProfileStore, instance=True), clock=lambda: 123,
                             new_operation=lambda: "op", allowed_errors=set())
        objects = [{"section": "settings", "name": f"a~/b{i}", "operation": "changed"} for i in range(256)]
        receipt = {"operation_id": str(uuid4()), "mode": "swap", "epoch": str(uuid4()),
                   "native_generation": "9", "sections": ["settings"], "objects": objects}
        extra = dict(objects[0], name="overflow")
        for invalid in ([*objects, extra], [*objects[:-1], dict(extra, section="routing")]):
            with pytest.raises(ValueError, match="Invalid change inventory"):
                await apply.receive("n", 4, dict(receipt, objects=invalid))
        plans.store_receipt.assert_not_awaited()
        await apply.receive("n", 4, receipt)
        plans.store_receipt.assert_awaited_once()
        assert plans.store_receipt.await_args.args[-1]["objects"] == objects

    asyncio.run(run())


def test_saved_assignment_requires_confirmation_and_uses_archived_source_for_rollback():
    async def run():
        target = create_autospec(AssignmentTarget, instance=True)
        key = RevisionKey("n", "cfg", 4, 8, 3)
        target.source.return_value = {"revision": 3}
        target.is_modern.return_value = True
        with pytest.raises(InvalidAssignment, match="confirmed apply plan"):
            await assign_saved(target, key, None)
        target.submit.assert_not_awaited()
        target.lookup_receipt.return_value = {"rollback_revision": 5}
        archive = {"revision": 5}
        target.previous_profile.return_value = archive
        target.archived_entries.return_value = [{"named": "r"}]
        await assign_saved(target, key, "op")
        target.previous_profile.assert_awaited_once_with(key, 5)
        target.submit.assert_awaited_once_with(key, "op", [{"named": "r"}], archive)
        target.compiled_entries.assert_not_awaited()

    asyncio.run(run())


def test_receipt_is_filtered_before_storage_and_missing_operation_performs_no_write():
    async def run():
        plans = create_autospec(PlanStore, instance=True)
        apply = CheckedApply(plans, create_autospec(ProfileStore, instance=True), clock=lambda: 123,
                             new_operation=lambda: "op", allowed_errors={"profile_conflict"})
        with pytest.raises(ValueError, match="Invalid preflight receipt"):
            await apply.receive("n", 4, {})
        plans.store_receipt.assert_not_awaited()
        epoch, operation = str(uuid4()), str(uuid4())
        await apply.receive("n", 4, {"operation_id": operation, "mode": "swap", "epoch": epoch,
            "native_generation": "2", "sections": ["private", "routing"], "objects": []})
        plans.store_receipt.assert_awaited_once_with("n", 4, operation, "ready", {
            "mode": "swap", "epoch": epoch, "native_generation": "2", "disruptive": True,
            "sections": ["routing"], "objects": [],
        })

    asyncio.run(run())


@pytest.mark.asyncio
async def test_certificate_renewal_defers_offline_nodes_and_never_takes_an_operator_plan():
    plans = create_autospec(PlanStore, instance=True)
    profiles = create_autospec(ProfileStore, instance=True)
    store = create_autospec(CertificateStore, instance=True)
    checked = CheckedApply(plans, profiles, clock=lambda: 1000, new_operation=lambda: "auto", allowed_errors=set())
    service = CertificateRenewal(checked, store)
    store.lock_due.return_value = {
        "tls_refresh_operation": "auto", "revision": 4, "source_config_revision": 8,
        "source_config_id": "doc", "tls_references": [{"id": "cert"}],
    }
    profiles.lock_running.return_value = False
    await service.refresh("n", 11)
    store.schedule.assert_awaited_once_with("n", 60)
    profiles.lock_running.return_value = True
    plans.pending.return_value = {"status": "ready", "operation_id": "operator", "expires": 1010}
    await service.refresh("n", 11)
    store.schedule.assert_awaited_with("n", 5)
    store.renewed_entries.assert_not_awaited()
    plans.queue.assert_not_awaited()
    plans.replace_preview.assert_not_awaited()
    store.publish.assert_not_awaited()
