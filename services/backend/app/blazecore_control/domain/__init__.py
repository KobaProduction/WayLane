"""Decisions about BlazeCore capabilities and generation changes, independent of the database."""

from dataclasses import dataclass


class StateConflict(Exception):
    """The node or its desired state no longer accepts this command."""


class InvalidSelection(ValueError):
    """The requested group, TLS preset or port mapping is not eligible."""


@dataclass(frozen=True)
class NodeCapabilities:
    approved_pilot: bool
    management: bool
    release_selection: bool


@dataclass(frozen=True)
class DesiredChange:
    node: str
    expected_generation: int
    action: str
    image: str | None
    preserve_configuration: bool


@dataclass(frozen=True)
class ProfileChange:
    node: str
    generation: int
    expected_revision: int
    host: str | None
    ports: dict
    preset_id: str | None


def authorize_desired(caps: NodeCapabilities, command: DesiredChange, stable_image: str):
    if not caps.approved_pilot:
        raise StateConflict("Approved Node with BlazeCore pilot capability required")
    if command.action == "deploy" and not caps.management:
        raise StateConflict("Node must support the BlazeCore management API")
    if command.action == "deploy" and command.image != stable_image and not caps.release_selection:
        raise StateConflict("Node update required for BlazeCore release selection")


def next_generation(previous, command: DesiredChange, maximum: int):
    current = previous["generation"] if previous else 0
    if command.expected_generation != current or current >= maximum:
        raise StateConflict("Reload current BlazeCore generation")
    if command.action == "deploy" and previous and previous["runtime_status"] != "stopped":
        raise StateConflict("Confirm BlazeCore stop before deployment")
    if command.action == "stop" and previous is None:
        raise StateConflict("BlazeCore has not been configured")
    return current + 1


def desired_view(row):
    if not row:
        return {"configured": False, "experimental": True, "generation": 0}
    return {"configured": True, "experimental": True, "generation": row["generation"],
            "applied_generation": row["applied_generation"], "action": row["action"],
            "status": row["runtime_status"], "image": row["image"], "error_code": row["last_error"],
            "reported_at": row["reported_at"]}
