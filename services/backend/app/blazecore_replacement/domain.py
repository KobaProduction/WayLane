"""Pure states and fences for replacing one owned BlazeCore runtime."""

import re
from collections.abc import Mapping
from dataclasses import asdict, dataclass
from hashlib import sha256
from json import dumps
from typing import Literal

Phase = Literal["preparing", "prepared", "confirming", "reconciling", "running", "failed", "expired",
                "rolled_back", "rollback_unknown"]
Action = Literal["prepare", "confirm"]
Delivery = Literal["never", "possible", "legacy_unknown"]
PROVIDER = "github_linux_amd64_archive_v1"
CAPABILITY = "blazecore.replacement.v1"
ACTIVATION = "blazecore.replacement-activation.v1"
ARCHIVE_CAPABILITY = "blazecore.official-archive.v1"
SHA256 = re.compile(r"sha256:[a-f0-9]{64}")
PREPARED_HASH = re.compile(r"[a-f0-9]{64}")
_OCI_IMAGE = re.compile(r"ghcr[.]io/(?:arthurkoba|kobaproduction)/blazecore@sha256:[a-f0-9]{64}")
_VERSION = re.compile(r"(?:0|[1-9][0-9]*)[.][1-9][0-9]*")
_LAUNCHER_REF = re.compile(r"gcr[.]io/distroless/cc-debian13@sha256:[a-f0-9]{64}")
_PRIOR_ARCHIVE_FIELDS = ("prior_archive_digest", "prior_archive_version", "prior_launcher_image", "prior_executable_digest")
PREPARE_SECONDS = 600
SWITCH_SECONDS = 180
MAX_GENERATION = 2_147_483_647
_BUSY = {"preparing", "prepared", "confirming", "reconciling", "rollback_unknown"}
_SWITCHING = {"confirming", "reconciling", "rollback_unknown"}


class Conflict(Exception):
    """Use a bounded public reason, never an exception from the runtime."""


@dataclass(frozen=True, slots=True)
class Baseline:
    node_uuid: str
    generation: int
    prior_image: str | None
    profile_revision: int
    source_config_id: str | None
    source_revision: int | None
    tls_preset_id: str | None
    tls_revision: int | None
    group_id: int | None
    epoch: str | None
    native_generation: str | None
    prior_archive_digest: str | None = None
    prior_archive_version: str | None = None
    prior_launcher_image: str | None = None
    prior_executable_digest: str | None = None

    def __post_init__(self) -> None:
        if not prior_identity_valid(self):
            raise Conflict("invalid_prior_artifact")


def prior_identity_valid(baseline: Baseline) -> bool:
    prior_archive = tuple(getattr(baseline, key) for key in _PRIOR_ARCHIVE_FIELDS)
    if baseline.prior_image is not None:
        return (isinstance(baseline.prior_image, str) and bool(_OCI_IMAGE.fullmatch(baseline.prior_image))
                and all(value is None for value in prior_archive))
    if not all(isinstance(value, str) for value in prior_archive):
        return False
    digest, version, launcher, executable = prior_archive
    return bool(SHA256.fullmatch(digest or "") and _VERSION.fullmatch(version or "")
                and _LAUNCHER_REF.fullmatch(launcher or "") and SHA256.fullmatch(executable or ""))


def baseline_payload(baseline: Baseline) -> dict:
    wire = asdict(baseline)
    # First-generation OCI journals and ordered action fingerprints stay identical.
    if baseline.prior_image is not None:
        for field in _PRIOR_ARCHIVE_FIELDS:
            del wire[field]
    return wire


@dataclass(frozen=True, slots=True)
class Artifact:
    provider: str
    release_id: str
    tag: str
    version: str
    source_sha: str
    asset_id: int
    asset_name: str
    asset_size: int
    archive_digest: str
    launcher_image: str


@dataclass(frozen=True, slots=True)
class Operation:
    operation_id: str
    approver_id: int
    phase: Phase
    baseline: Baseline
    artifact: Artifact
    expires_at: int
    reason: str | None = None
    prepared_fingerprint: str | None = None
    executable_digest: str | None = None
    result_generation: int | None = None
    result_profile_revision: int | None = None
    result_epoch: str | None = None
    result_native_generation: str | None = None
    commit_deadline: int | None = None
    confirm_delivery: Delivery = "never"

    @property
    def target_generation(self) -> int:
        return self.baseline.generation + 1

    @property
    def fingerprint(self) -> str:
        # Bind the user-readable confirmation to the measured Node proof as well.
        canonical = [self.operation_id, baseline_payload(self.baseline), asdict(self.artifact), self.prepared_fingerprint]
        return sha256(dumps(canonical, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


@dataclass(frozen=True, slots=True)
class Report:
    operation_id: str
    status: str
    prepared_fingerprint: str | None = None
    version: str | None = None
    archive_digest: str | None = None
    launcher_image: str | None = None
    executable_digest: str | None = None
    applied_generation: int | None = None
    runtime_epoch: str | None = None
    native_generation: str | None = None
    profile_revision: int | None = None
    failure_code: str | None = None


def delivery_state(phase: str, outcome: Mapping) -> Delivery:
    delivery = outcome.get("confirm_delivery")
    if delivery in {"never", "possible", "legacy_unknown"}:
        return delivery
    # A row created before dispatch tracking cannot prove that nothing was sent.
    return "legacy_unknown" if phase == "confirming" else "never"


def projected_phase(phase: Phase, expires_at: int, deadline: int | None, delivery: Delivery, now: int) -> Phase:
    if now >= expires_at and phase in {"prepared", "preparing"}:
        return "expired"
    if phase == "confirming" and now >= (expires_at if deadline is None else deadline):
        return "expired" if delivery == "never" else "rollback_unknown"
    return phase


def current_phase(op: Operation, now: int) -> Phase:
    return projected_phase(op.phase, op.expires_at, op.commit_deadline, op.confirm_delivery, now)


def busy(op: Operation | None, now: int) -> bool:
    return op is not None and current_phase(op, now) in _BUSY


def switching(phase: str | None) -> bool:
    return phase in _SWITCHING


def ready_baseline(baseline: Baseline, generation: int, revision: int) -> None:
    if baseline.generation != generation or baseline.profile_revision != revision:
        raise Conflict("baseline_changed")
    if baseline.generation >= MAX_GENERATION:
        raise Conflict("generation_exhausted")


def reviewed_baseline(op: Operation, current: Baseline) -> None:
    if current != op.baseline:
        raise Conflict("baseline_changed")


def allowed_to_confirm(op: Operation, now: int, approver_id: int, fingerprint: str) -> None:
    if current_phase(op, now) != "prepared" or op.approver_id != approver_id:
        raise Conflict("replacement_not_prepared")
    if op.fingerprint != fingerprint or not op.prepared_fingerprint:
        raise Conflict("replacement_changed")


def same_artifact(op: Operation, report: Report) -> bool:
    return (report.version == op.artifact.version and report.archive_digest == op.artifact.archive_digest
            and report.launcher_image == op.artifact.launcher_image and bool(SHA256.fullmatch(report.executable_digest or "")))


def prepared_proof(op: Operation, report: Report) -> bool:
    return bool(PREPARED_HASH.fullmatch(report.prepared_fingerprint or "")) and same_artifact(op, report)


def exact_candidate(op: Operation, report: Report) -> bool:
    return (same_artifact(op, report) and report.prepared_fingerprint == op.prepared_fingerprint
            and report.executable_digest == op.executable_digest and report.applied_generation == op.target_generation
            and report.profile_revision == op.baseline.profile_revision and bool(report.runtime_epoch)
            and bool(report.native_generation) and report.runtime_epoch != op.baseline.epoch)


def verified_rollback(op: Operation, report: Report) -> bool:
    # Only an undisturbed exact prior runtime can be confirmed here. A restart
    # requires separately confirmed fresh profile/access before claiming recovery.
    return (report.prepared_fingerprint == op.prepared_fingerprint
            and report.applied_generation == op.baseline.generation and bool(op.baseline.epoch)
            and report.profile_revision == op.baseline.profile_revision and report.runtime_epoch == op.baseline.epoch
            and report.native_generation == op.baseline.native_generation)
