"""Composition and stable HTTP failure mapping for the node BlazeCore endpoints."""

from contextlib import contextmanager

from fastapi import HTTPException

from app.blazecore_control.adapters import SQLBlazeState
from app.blazecore_control.application import BlazeControl
from app.blazecore_control.domain import DesiredChange, InvalidSelection, ProfileChange, StateConflict
from app.blazecore_control.domain.release import BLAZE_MAX_GENERATION, BLAZE_STABLE_IMAGE


@contextmanager
def blaze_control(db):
    try:
        yield BlazeControl(SQLBlazeState(db), BLAZE_STABLE_IMAGE, BLAZE_MAX_GENERATION)
    except StateConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    except InvalidSelection as exc:
        raise HTTPException(422, str(exc)) from exc


def desired_change(node, body):
    return DesiredChange(str(node), body.expected_generation, body.action, body.image, body.preserve_configuration)


def profile_change(node, body):
    return ProfileChange(str(node), body.expected_generation, body.expected_revision, body.host, body.ports,
                         str(body.preset_id) if body.preset_id else None)
