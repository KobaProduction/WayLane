"""Revision and lifecycle rules for AWG desired state. No live-node command is sent here."""

from dataclasses import dataclass, field
from typing import Literal

Action = Literal["deploy", "reconfigure", "stop"]


class StateConflict(ValueError):
    """The node or its current desired generation cannot accept this action."""


class MissingConfiguration(ValueError):
    """An operation requiring a profile has no configuration."""


@dataclass(frozen=True)
class Change:
    node: str
    action: Action
    expected_generation: int | None
    config: dict | None = field(repr=False)


@dataclass(frozen=True)
class Current:
    generation: int
    status: str
    config: dict | None = field(repr=False)


def checked_capabilities(caps: frozenset[str] | None) -> frozenset[str]:
    if not caps or "awg.protobuf.binary" not in caps:
        raise StateConflict("Approved Node with accepted AWG capability required")
    return caps


def checked_config(change: Change, previous: Current | None) -> dict | None:
    if previous is not None:
        if change.expected_generation != previous.generation:
            raise StateConflict("Reload current AWG generation before changing it")
        if previous.status == "pending":
            raise StateConflict("An AWG operation is still pending")
    elif change.action != "deploy":
        raise StateConflict("AWG must be deployed before changing it")
    if change.action == "reconfigure" and previous is not None and previous.status != "running":
        raise StateConflict("AWG must be running for peer reconfiguration")
    if change.action == "deploy" and previous and previous.status == "running":
        raise StateConflict("Stop AWG before deploying another interface")
    config = change.config if change.config is not None else (previous.config if previous else None)
    if change.action in {"deploy", "reconfigure"} and config is None:
        raise MissingConfiguration("AWG Core configuration required")
    return config
