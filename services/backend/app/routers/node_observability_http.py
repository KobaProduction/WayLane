"""Wire the operator reports to their DB reader and map application errors to the existing HTTP contract."""

from contextlib import contextmanager
from datetime import UTC, datetime

from fastapi import HTTPException

from app.node_observability.adapters import SQLObservations
from app.node_observability.application import NodeReports
from app.node_observability.domain import InvalidScope, NodeMissing, WindowTooLarge
from app.routers.node_xray_resources import xray_assignment_available


@contextmanager
def reports(db):
    try:
        yield NodeReports(
            SQLObservations(db), lambda: datetime.now(UTC), assignment_available=xray_assignment_available,
        )
    except InvalidScope as exc:
        raise HTTPException(422, str(exc)) from exc
    except NodeMissing as exc:
        raise HTTPException(404, str(exc)) from exc
    except WindowTooLarge as exc:
        raise HTTPException(409, str(exc)) from exc
