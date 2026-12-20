"""Decisions about BlazeCore capabilities and generation changes, independent of the database."""

from dataclasses import dataclass

from .archive import decode_archive_config
from .official import OfficialRelease, decode_official_config, is_official_namespace


class StateConflict(Exception):
    """The node or its desired state no longer accepts this command."""


class InvalidSelection(ValueError):
    """The requested group, TLS preset or port mapping is not eligible."""


@dataclass(frozen=True)
class NodeCapabilities:
    approved_pilot: bool
    management: bool
    release_selection: bool
    official_image: bool = False


@dataclass(frozen=True)
class DesiredChange:
    node: str
    expected_generation: int
    action: str
    image: str | None
    preserve_configuration: bool
    release: OfficialRelease | None = None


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
    if command.action == "deploy" and is_official_namespace(command.image):
        if not caps.official_image:
            raise StateConflict("Node update required for official BlazeCore releases")
        if command.release is None or not command.release.valid():
            raise InvalidSelection("Choose a verified official BlazeCore release")
    elif command.release is not None:
        raise InvalidSelection("Official release metadata cannot change a legacy deployment")


def _confirmed_stop(previous) -> bool:
    return previous.get("applied_generation") == previous["generation"] and previous.get("reported_at") is not None


def failed_initial_install(row) -> bool:
    return bool(row and row.get("action") == "deploy" and row.get("runtime_status") == "error"
                and row.get("last_error") == "blazecore_apply_failed" and row.get("applied_generation") == 0
                and row.get("reported_at") is not None)


def next_generation(previous, command: DesiredChange, maximum: int):
    current = previous["generation"] if previous else 0
    if command.expected_generation != current or current >= maximum:
        raise StateConflict("Reload current BlazeCore generation")
    if command.action == "deploy" and command.release and failed_initial_install(previous):
        # The driver still checks the local journal and absence of an owned child.
        return current + 1
    if command.action == "deploy" and previous and previous["runtime_status"] != "stopped":
        raise StateConflict("Confirm BlazeCore stop before deployment")
    if command.release is not None and previous and not _confirmed_stop(previous):
        raise StateConflict("Wait for the Node to acknowledge the stopped BlazeCore generation")
    if command.action == "stop" and previous is None:
        raise StateConflict("BlazeCore has not been configured")
    return current + 1


def desired_view(row):
    if not row:
        return {"configured": False, "experimental": True, "generation": 0}
    view = {"configured": True, "experimental": True, "generation": row["generation"],
            "applied_generation": row["applied_generation"], "action": row["action"],
            "status": row["runtime_status"], "image": row["image"], "error_code": row["last_error"],
            "reported_at": row["reported_at"]}
    if archive := confirmed_archive_view(row):
        return {**view, **archive}
    if version := confirmed_official_version(row):
        view["reported_version"] = version
    return view


def confirmed_archive_view(row) -> dict | None:
    if row["image"] is not None or row["action"] != "deploy" or row["runtime_status"] != "running":
        return None
    if row["generation"] != row["applied_generation"] or row["reported_at"] is None:
        return None
    archive = decode_archive_config(row.get("config"))
    if archive is None:
        return None
    release = archive.release
    return {
        "execution_provider": release.provider, "reported_version": release.version,
        "archive_digest": release.archive_digest, "launcher_image": release.launcher_image,
    }


def confirmed_official_version(row) -> str | None:
    if row["runtime_status"] not in {"running", "disabled"} or row["generation"] != row["applied_generation"]:
        return None
    if row["reported_at"] is None or not is_official_namespace(row["image"]):
        return None
    release = decode_official_config(row.get("config"))
    return release.version if release is not None else None
