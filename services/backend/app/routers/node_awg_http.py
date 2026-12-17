"""FastAPI composition edge for AWG administration. Binary telemetry and reports are independent."""

from contextlib import contextmanager

from fastapi import HTTPException

from app.awg_control.adapters import SQLDesiredState
from app.awg_control.application import AWGControl
from app.awg_control.domain import Change, MissingConfiguration, StateConflict
from app.awg_control.domain.endpoint import AWG_ENDPOINT_CAPABILITY, requires_peer_endpoint


@contextmanager
def awg_control(db):
    try:
        yield AWGControl(SQLDesiredState(db), AWG_ENDPOINT_CAPABILITY, requires_peer_endpoint)
    except StateConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    except MissingConfiguration as exc:
        raise HTTPException(422, str(exc)) from exc


def awg_change(node, body):
    return Change(str(node), body.action, body.expected_generation, body.config)
