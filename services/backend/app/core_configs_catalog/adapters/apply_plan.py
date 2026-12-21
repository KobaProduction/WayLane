"""Compatibility/composition edge shared by the FastAPI catalog and binary control workers.

Callers retain ownership of the node/desired lock and of the confirmation/finish
transaction. The checked-apply application itself does not know about HTTP or SQL.
"""

import time
from uuid import uuid4

from app.blazecore_apply.adapters import BackendProfiles, NativeAssignment, SQLPlans, WriteNativeProfile
from app.blazecore_apply.application import CheckedApply, assign_saved
from app.blazecore_apply.domain import ApplyConflict, RevisionKey
from app.blazecore_profile.domain import PROFILE_ERRORS
from app.core_wireguard_deployment.adapters import WireGuardInventoryConflict, validate_native_ranges
from app.core_wireguard_deployment.domain import WireGuardSubnetRejected


def checked_apply(db, operation=None):
    return CheckedApply(SQLPlans(db), BackendProfiles(db), clock=lambda: int(time.time()),
                        new_operation=lambda: operation or str(uuid4()), allowed_errors=PROFILE_ERRORS)


async def previous_profile(db, node, config_id, generation, revision):
    return await checked_apply(db).previous(node, config_id, generation, revision)


async def reject_queued(db, node, generation):
    await checked_apply(db).reject_queued(node, generation)


async def assign(db, node, config_id, generation, profile_revision, config_revision, operation,
                 *, modern_entries, write_profile: WriteNativeProfile):
    target = NativeAssignment(db, modern_entries, lookup, previous_profile, write_profile)
    return await assign_saved(target, RevisionKey(node, config_id, generation, profile_revision, config_revision),
                              operation)


async def prepare(db, key: RevisionKey, rollback_revision: int | None = None, *, operation=None):
    return await checked_apply(db, operation).prepare(key, rollback_revision)


async def lookup(db, config_id, operation):
    return await checked_apply(db).lookup(config_id, operation)


async def before_assignment(db, key: RevisionKey, operation: str, confirm_disruption: bool):
    return await checked_apply(db).before_assignment(key, operation, confirm_disruption)


async def consume(db, node, operation, profile, entries, config_id, config_revision, generation, revision):
    try:
        await validate_native_ranges(db, node, entries)
    except WireGuardSubnetRejected as exc:
        raise ApplyConflict(str(exc)) from exc
    except WireGuardInventoryConflict as exc:
        raise ApplyConflict("WireGuard range inventory is unavailable") from exc
    return await checked_apply(db).consume(RevisionKey(node, config_id, generation, revision, config_revision),
                                      operation, profile, entries)


async def pending(db, node, generation):
    return await checked_apply(db).pending(node, generation)


async def finish(db, node, generation, revision, status, error_code=None, *, epoch=None, native_generation=None):
    await SQLPlans(db).finish(node, generation, revision, status, error_code, epoch, native_generation)


async def receive(db, node, generation, data):
    return await checked_apply(db).receive(node, generation, data)
