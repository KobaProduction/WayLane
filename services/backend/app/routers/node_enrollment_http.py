"""Translate node registry application errors at the HTTP delivery boundary."""

import secrets
from contextlib import contextmanager
from datetime import UTC, datetime

from fastapi import HTTPException

from app.node_enrollment.adapters import SQLRegistry
from app.node_enrollment.application import Registry
from app.node_enrollment.domain import (
    CannotApproveRevoked,
    EmptyInvitationUpdate,
    EnrollmentLimit,
    IdentityConflict,
    InvalidInvitation,
    InvalidNodeCredential,
    NodeNotApproved,
    RegistrationCollision,
    RevokedRegistration,
    UnknownInvitation,
    UnknownRegistration,
)


@contextmanager
def registry(db):
    try:
        yield Registry(SQLRegistry(db), lambda: datetime.now(UTC), lambda: "wl_disc_" + secrets.token_urlsafe(32))
    except (UnknownInvitation, UnknownRegistration) as exc:
        raise HTTPException(404, str(exc)) from exc
    except EmptyInvitationUpdate as exc:
        raise HTTPException(422, str(exc)) from exc
    except (CannotApproveRevoked, IdentityConflict, RegistrationCollision) as exc:
        raise HTTPException(409, str(exc)) from exc
    except (InvalidInvitation, InvalidNodeCredential) as exc:
        raise HTTPException(401, str(exc)) from exc
    except (RevokedRegistration, NodeNotApproved) as exc:
        raise HTTPException(403, str(exc)) from exc
    except EnrollmentLimit as exc:
        raise HTTPException(429, str(exc)) from exc
