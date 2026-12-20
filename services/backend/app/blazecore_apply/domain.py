"""Hot-swap identities and receipt semantics; no transport or persistence dependencies."""

from collections.abc import Callable, Mapping, Set as AbstractSet
from dataclasses import dataclass
from enum import StrEnum
from typing import Any
from uuid import UUID


class InvalidAssignment(ValueError):
    """Saved-config assignment failed its document or revision precondition."""


class ApplyConflict(Exception):
    """The operation cannot be performed against the caller's expected state."""


def require_non_disruptive(receipt: Mapping[str, Any], *, confirmed: bool) -> None:
    if receipt.get("disruptive") and not confirmed:
        raise ApplyConflict("Confirm possible connection interruption")


@dataclass(frozen=True)
class RevisionKey:
    node: str
    config_id: str
    generation: int
    profile_revision: int
    config_revision: int


def profile_blocks_modern_replacement(
    profile: Mapping[str, Any] | None, classify: Callable[[str | None], bool],
) -> bool:
    """An existing profile without a provable JSON v1 source must stay intact."""
    if not profile or not any(profile.get(key) is not None for key in (
        "encrypted_native_config", "encrypted_xhttp_publications", "source_config_id", "source_config_revision",
    )):
        return False
    try:
        return not classify(profile.get("encrypted_native_config"))
    except (TypeError, ValueError, KeyError):
        return True


class ArchiveDisposition(StrEnum):
    PRESERVE = "preserve"
    CLEAR = "clear"
    REMEMBER = "remember"


def active_archive_disposition(
    profile: Mapping[str, Any] | None, classify: Callable[[str | None], bool],
) -> ArchiveDisposition:
    if not profile or profile["status"] != "applied" or profile["applied_revision"] != profile["revision"]:
        return ArchiveDisposition.PRESERVE
    if not classify(profile["encrypted_native_config"]):
        return ArchiveDisposition.PRESERVE
    return ArchiveDisposition.REMEMBER if profile["source_config_id"] else ArchiveDisposition.CLEAR


def owns_rollback_profile(
    snapshot: Mapping[str, Any] | None, config_id: str, generation: int, classify: Callable[[str | None], bool],
) -> bool:
    return bool(snapshot and snapshot["generation"] == generation and snapshot["source_config_id"] == config_id
                and classify(snapshot["encrypted_native_config"]))


def preview_expired(row, now: int) -> bool:
    return row["status"] in ("checking", "ready") and row["expires"] < now


def target_matches(targets, key: RevisionKey, *, require_generation: bool) -> bool:
    return any(target["node_uuid"] == key.node and target["profile_revision"] == key.profile_revision
               and (not require_generation or target["generation"] == key.generation) for target in targets)


class InvalidPreflightReceipt(ValueError):
    """Malformed response from the preflight protocol."""


_RECEIPT_SECTIONS = (
    "inbounds", "outbounds", "routing", "groups", "settings", "certificates",
    "chains", "dns", "rule_sets", "probes",
)


def _preflight_changes(data: dict) -> dict:
    reported = data.get("sections", [])
    objects = data.get("objects", [])
    if (not isinstance(reported, list) or len(reported) > 32
            or any(not isinstance(section, str) for section in reported)
            or not isinstance(objects, list) or len(objects) > 256):
        raise ValueError("Invalid change inventory")
    claimed = set(reported)
    sections = [name for name in _RECEIPT_SECTIONS if name in claimed]
    accepted = []
    for item in objects:
        fields = item if isinstance(item, dict) else {}
        section, name, operation = fields.get("section"), fields.get("name"), fields.get("operation")
        if (not isinstance(section, str) or section not in claimed or not isinstance(name, str)
                or not name or operation not in ("added", "removed", "changed")):
            raise ValueError("Invalid change inventory")
        if section in sections and len(name) <= 128:
            accepted.append({"section": section, "name": name, "operation": operation})
    return {"sections": sections, "objects": accepted}


def _preflight_receipt(data: dict, allowed_errors: AbstractSet[str]) -> tuple[str, dict]:
    if "error_code" in data:
        error = data["error_code"]
        if (not isinstance(error, str) or error not in allowed_errors
                or any(field in data for field in ("mode", "epoch", "native_generation"))):
            raise ValueError("Invalid preflight receipt")
        return "error", {"error_code": error}
    mode, epoch, native = (data.get(field) for field in ("mode", "epoch", "native_generation"))
    disruptive = data.get("disruptive", True)
    if mode == "patch" and (disruptive or data.get("sections") != ["certificates"] or data.get("objects")):
        raise ValueError("Invalid plan for a live certificate patch")
    if (mode not in ("unchanged", "swap", "patch") or not isinstance(epoch, str) or len(epoch) != 36
            or not isinstance(disruptive, bool) or not isinstance(native, str)
            or not native.isascii() or not native.isdecimal() or len(native) > 20
            or native.startswith("0") or int(native) > 2**64 - 1):
        raise ValueError("Invalid plan response")
    return "ready", {
        "mode": mode, "epoch": str(UUID(epoch)), "native_generation": native,
        "disruptive": disruptive, **_preflight_changes(data),
    }


def parsed_receipt(data: dict, allowed_errors: AbstractSet[str]) -> tuple[str, str, dict]:
    operation = data.get("operation_id")
    if not isinstance(operation, str) or len(operation) != 36 or str(UUID(operation)) != operation:
        raise InvalidPreflightReceipt("Invalid preflight receipt")
    status, receipt = _preflight_receipt(data, allowed_errors)
    return operation, status, receipt


def can_advance_renewal(plan, operation: str | None) -> bool:
    if not plan:
        return True
    if plan["status"] in {"checking", "queued"}:
        return False
    return plan["status"] != "ready" or plan["operation_id"] == operation


def require_live_renewal(receipt: Mapping[str, Any]) -> None:
    require_non_disruptive(receipt, confirmed=False)
    if receipt.get("mode") not in {"patch", "unchanged"}:
        raise ApplyConflict("TLS renewal requires a live certificate source")
