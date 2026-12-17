"""Compatibility/composition edge shared by the FastAPI catalog and binary control workers.

Callers retain ownership of the node/desired lock and of the confirmation/finish
transaction. The checked-apply application itself does not know about HTTP or SQL.
"""

import time
from contextlib import contextmanager
from uuid import uuid4

from fastapi import HTTPException

from app.blazecore_apply.adapters import BackendProfiles, NativeAssignment, SQLPlans
from app.blazecore_apply.application import CheckedApply, assign_saved
from app.blazecore_apply.domain import ApplyConflict, InvalidAssignment, RevisionKey
from app.node_blazecore_profile import PROFILE_ERRORS

AssignmentPrecondition = InvalidAssignment


@contextmanager
def _checked(db):
    try:
        yield CheckedApply(SQLPlans(db), BackendProfiles(db), clock=lambda: int(time.time()),
                           new_operation=lambda: str(uuid4()), allowed_errors=PROFILE_ERRORS)
    except ApplyConflict as exc:
        raise HTTPException(409, str(exc)) from exc


def _key(config_id, body):
    return RevisionKey(str(body.node_uuid), config_id, body.expected_generation,
                       body.expected_profile_revision, body.expected_config_revision)


async def previous_profile(db, node, config_id, generation, revision):
    with _checked(db) as apply:
        return await apply.previous(node, config_id, generation, revision)


async def reject_queued(db, node, generation):
    with _checked(db) as apply:
        await apply.reject_queued(node, generation)


async def assign(db, node, config_id, generation, profile_revision, config_revision, operation,
                 *, writer, modern_entries):
    target = NativeAssignment(db, writer, modern_entries, lookup, previous_profile)
    return await assign_saved(target, RevisionKey(node, config_id, generation, profile_revision, config_revision),
                              operation)


async def prepare(db, config_id, body):
    with _checked(db) as apply:
        return await apply.prepare(_key(config_id, body), getattr(body, "rollback_revision", None))


async def lookup(db, config_id, operation):
    with _checked(db) as apply:
        return await apply.lookup(config_id, operation)


async def before_assignment(db, config_id, body):
    with _checked(db) as apply:
        return await apply.before_assignment(_key(config_id, body), str(body.operation_id), body.confirm_disruption)


async def consume(db, node, operation, profile, entries, config_id, config_revision, generation, revision):
    with _checked(db) as apply:
        return await apply.consume(RevisionKey(node, config_id, generation, revision, config_revision),
                                   operation, profile, entries)


async def pending(db, node, generation):
    with _checked(db) as apply:
        return await apply.pending(node, generation)


async def finish(db, node, generation, revision, status, error_code=None, *, epoch=None, native_generation=None):
    await SQLPlans(db).finish(node, generation, revision, status, error_code, epoch, native_generation)


async def receive(db, node, generation, data):
    with _checked(db) as apply:
        return await apply.receive(node, generation, data)
