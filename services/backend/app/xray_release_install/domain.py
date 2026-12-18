"""Prepare before an explicitly authorized bounded Xray restart."""

import re
from dataclasses import asdict, dataclass, replace
from hashlib import sha256
from json import dumps
from typing import ClassVar, Literal

CAPABILITY = "xray.official-release-install.v1"
OBSERVE_CAPABILITY = "xray.official-release-observe.v1"
CORE_ID = "xray/default"
PROVIDER = "xtls_oci_v1"
MAX_GENERATION = 2_147_483_647
PREPARE_SECONDS = 600
COMMIT_SECONDS = 150
HASH = re.compile(r"[0-9a-f]{64}")
IMAGE = re.compile(r"ghcr\.io/xtls/xray-core@sha256:[0-9a-f]{64}")
type Action = Literal["prepare", "confirm", "observe"]
type Phase = Literal["preparing", "prepared", "confirming", "running", "failed", "expired",
                     "rolled_back", "rollback_unknown"]


class Conflict(ValueError):
    """Fixed engine-operation reason, never a private diagnostic."""


@dataclass(frozen=True, slots=True)
class Artifact:
    provider: ClassVar[str] = PROVIDER
    image: str
    version: str
    source_sha: str


@dataclass(frozen=True, slots=True)
class Baseline:
    node_uuid: str
    generation: int
    image_version: str
    prior_image: str | None
    content_fingerprint: str
    tls_revisions_fingerprint: str


@dataclass(frozen=True, slots=True)
class Operation:
    operation_id: str
    actor_id: int
    phase: Phase
    baseline: Baseline
    release_id: str
    artifact: Artifact
    expires_at: int
    prepared_fingerprint: str | None = None
    prepared_prior_image: str | None = None
    commit_deadline: int | None = None
    dispatched: bool = False
    result_generation: int | None = None
    result_version: str | None = None
    reason: str | None = None

    @property
    def target_generation(self) -> int:
        return self.baseline.generation + 1

    @property
    def fingerprint(self) -> str:
        value = (self.operation_id, asdict(self.baseline), self.release_id, asdict(self.artifact),
                 self.expires_at, self.prepared_fingerprint, self.prepared_prior_image)
        return sha256(dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


@dataclass(frozen=True, slots=True)
class Report:
    operation_id: str
    status: str
    prepared_fingerprint: str | None
    image: str | None
    version: str | None
    applied_generation: int | None
    error_code: str | None = None
    prior_image: str | None = None


def current_phase(op: Operation, now: int) -> Phase:
    if now >= op.expires_at and op.phase in {"preparing", "prepared"}:
        return "expired"
    if op.phase == "confirming" and op.commit_deadline is not None and now >= op.commit_deadline:
        return "rollback_unknown" if op.dispatched else "expired"
    return op.phase


def available_to_start(op: Operation | None, now: int) -> bool:
    return op is None or current_phase(op, now) in {"running", "failed", "rolled_back", "expired"}


def reviewed(op: Operation, baseline: Baseline, generation: int | None = None) -> None:
    if baseline != op.baseline or (generation is not None and baseline.generation != generation):
        raise Conflict("baseline_changed")


def same_serving_configuration(op: Operation, baseline: Baseline, generation: int | None = None) -> None:
    # Preset publication can advance independently; binding IDs and inbound
    # tags remain part of the serving fingerprint. No profile write is inferred.
    reviewed(op, replace(baseline, tls_revisions_fingerprint=op.baseline.tls_revisions_fingerprint), generation)


def allowed_to_confirm(op: Operation, now: int, actor: int, fingerprint: str) -> None:
    if current_phase(op, now) != "prepared" or op.actor_id != actor:
        raise Conflict("replacement_not_prepared")
    if not op.prepared_fingerprint or op.fingerprint != fingerprint:
        raise Conflict("replacement_changed")


def prepared(op: Operation, report: Report) -> bool:
    prior = op.baseline.prior_image
    return (report.status == "prepared" and report.image == op.artifact.image and report.version == op.artifact.version
            and report.applied_generation is None and bool(HASH.fullmatch(report.prepared_fingerprint or ""))
            and bool(IMAGE.fullmatch(report.prior_image or "")) and (prior is None or report.prior_image == prior))


def measured_running(op: Operation, report: Report) -> bool:
    return (report.status == "running" and report.image == op.artifact.image and report.version == op.artifact.version
            and report.applied_generation == op.target_generation)


def measured_rollback(op: Operation, report: Report) -> bool:
    prior = op.prepared_prior_image
    return (bool(prior and IMAGE.fullmatch(prior)) and report.image == prior
            and report.version == op.baseline.image_version and report.applied_generation == op.baseline.generation)
