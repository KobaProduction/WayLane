"""Xray desired-state transitions with no HTTP, database, or runtime dependency."""

from dataclasses import dataclass, field
from typing import Literal

Action = Literal["deploy", "update", "restart", "stop", "reconfigure"]


class StateConflict(ValueError):
    """The node or its current desired generation cannot accept this action."""


class InvalidConfiguration(ValueError):
    """Required settings are missing, or a saved configuration cannot be applied."""


@dataclass(frozen=True)
class Node:
    approved: bool
    binary: bool


@dataclass(frozen=True)
class Current:
    generation: int
    status: str
    image: str
    config: dict | None = field(repr=False)
    region: str | None = None
    source: int | None = None
    confirmed: bool = False


@dataclass(frozen=True)
class Change:
    node: str
    action: Action
    expected_generation: int | None
    image: str | None
    config: dict | None = field(repr=False)
    region: str | None = None


@dataclass(frozen=True)
class Deploy:
    node: str
    core: int | str
    expected_generation: int
    image: str | None
    revision: int | None = None


@dataclass(frozen=True)
class SavedProfile:
    key: int | str
    name: str
    public_config: dict = field(repr=False)
    image: str | None
    revision: int | None = None


@dataclass(frozen=True)
class Queued:
    generation: int
    action: Action
    image: str
    config: dict | None = field(repr=False)
    region: str | None = None
    source: int | str | None = None
    revision: int | None = None
    preserve_document: bool = False

    def acknowledgement(self):
        return {"generation": self.generation, "status": "pending", "action": self.action,
                "image_version": self.image, "region": self.region}


def failed_initial_install(row) -> bool:
    return bool(row and row["action"] == "install" and row["runtime_status"] == "error"
                and row["applied_generation"] == 0 and row["reported_at"] is not None
                and row["last_error"] == "core_command_failed")


def check_desired_change(command: Change, previous: Current | None):
    if previous and previous.status == "disabled" and command.action != "stop":
        raise StateConflict("Enable Xray before changing its configuration")
    if command.action != "reconfigure" and command.expected_generation is not None and (
        not previous or previous.generation != command.expected_generation
    ):
        raise StateConflict("Xray generation changed; reload Node status before applying")
    if command.action != "reconfigure":
        return
    if previous is None or command.expected_generation != previous.generation:
        raise StateConflict("Reload current Agent generation before a live change")
    if previous.status == "pending":
        raise StateConflict("An Xray operation is already pending")


def check_deploy(command: Deploy, previous: Current | None):
    if previous and previous.status == "disabled":
        raise StateConflict("Enable Xray before assigning a configuration")
    if command.expected_generation != (previous.generation if previous else 0):
        raise StateConflict("Xray generation changed; reload Node status before deploying")
    if isinstance(command.core, str) and (not previous or not previous.confirmed):
        raise StateConflict("Install Xray and wait for confirmation before assigning a shared configuration")
    if previous and previous.status == "pending":
        raise StateConflict("Another Xray operation is already pending")


def desired_queue(command: Change, previous: Current | None, default_image: str) -> Queued:
    config = command.config if command.config is not None else (previous.config if previous else None)
    if command.action in {"deploy", "update", "reconfigure"} and not config:
        raise InvalidConfiguration("Xray configuration required on first deployment")
    if command.action in {"restart", "stop", "reconfigure"} and previous is None:
        raise StateConflict("Xray has not been configured")
    return Queued(
        previous.generation + 1 if previous else 1, command.action,
        command.image or (previous.image if previous else default_image), config,
        command.region if command.region is not None else (previous.region if previous else None),
        previous.source if previous and command.config is None else None,
        preserve_document=command.config is None,
    )


def deploy_queue(profile: SavedProfile, previous: Current | None, default_image: str) -> Queued:
    return Queued(
        previous.generation + 1 if previous else 1, "deploy",
        previous.image if previous and previous.status == "running" else profile.image or default_image, profile.public_config,
        previous.region if previous else None, profile.key, profile.revision,
    )


@dataclass(frozen=True)
class AgentDesired:
    generation: int
    applied_generation: int
    action: str
    image: str
    region: str | None
    source_core: int | None
    saved_config: dict | None = field(repr=False)

    def effective(self, config: dict | None, certificates: list[dict]) -> dict:
        return {"configured": True, "generation": self.generation, "action": self.action, "image_version": self.image,
                "config": config, "region": self.region, "applied_generation": self.applied_generation,
                "tls_certificates": certificates}


@dataclass(frozen=True)
class AgentReport:
    node: str
    generation: int
    status: str
    error: str | None = field(repr=False)

    def reconcile(self, previous: tuple[int, int] | None) -> tuple[int, str | None]:
        if previous is None or previous[0] != self.generation:
            raise StateConflict("Stale Xray desired generation")
        return (previous[1], self.error) if self.status == "error" else (self.generation, None)
