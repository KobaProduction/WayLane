"""Revision fence for standalone subscription policy fields shown to an operator."""

from dataclasses import dataclass
from datetime import UTC, datetime
from hashlib import sha256
from json import dumps
from uuid import UUID


@dataclass(frozen=True)
class StandaloneSnapshot:
    uuid: UUID
    edited: datetime | None
    groups: tuple[int, ...]
    expiry: datetime | None
    traffic_limit: int | None
    device_limit: int | None
    status: str
    entitlement_revision: int
    policy_revision: int


def _instant(value: datetime | None) -> str | None:
    if value is None:
        return None
    return (value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)).isoformat()


def standalone_edit_version(state: StandaloneSnapshot) -> str:
    fields = (
        str(state.uuid), _instant(state.edited), sorted(state.groups), _instant(state.expiry),
        state.traffic_limit, state.device_limit, state.status, state.entitlement_revision, state.policy_revision,
    )
    return sha256(dumps(fields, separators=(",", ":")).encode()).hexdigest()
