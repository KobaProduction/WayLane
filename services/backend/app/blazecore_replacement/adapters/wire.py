"""Exact payloads for the dedicated authenticated binary operation, never legacy CoreResult."""

from dataclasses import asdict

from pydantic import UUID4, BaseModel, ConfigDict, Field, field_validator

from ..domain import Action, Conflict, Operation, Report, baseline_payload

KIND = "blaze_replacement"
RESULT = "blaze_replacement_result"


class WireResult(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation_id: UUID4
    prepared_fingerprint: str | None = Field(default=None, pattern=r"^[a-f0-9]{64}$")
    version: str | None = Field(default=None, pattern=r"^[0-9]+\.[0-9]+(?:\.[0-9]+)?$", max_length=23)
    archive_digest: str | None = Field(default=None, pattern=r"^sha256:[a-f0-9]{64}$")
    launcher_image: str | None = Field(default=None, max_length=200)
    executable_digest: str | None = Field(default=None, pattern=r"^sha256:[a-f0-9]{64}$")
    applied_generation: int | None = Field(default=None, ge=1, le=2_147_483_647)
    profile_revision: int | None = Field(default=None, ge=0, le=2_147_483_647)
    runtime_epoch: UUID4 | None = None
    native_generation: str | None = Field(default=None, pattern=r"^[1-9][0-9]{0,19}$")

    @field_validator("applied_generation", "profile_revision", mode="before")
    @classmethod
    def exact_wire_number(cls, value):
        # Protobuf Struct represents all JSON numbers as doubles.
        if value is not None and type(value) not in (int, float):
            raise ValueError("BlazeCore receipt number required")
        return value

    @field_validator("native_generation")
    @classmethod
    def exact_native_generation(cls, value):
        if value is not None and int(value) > 2**64 - 1:
            raise ValueError("BlazeCore native generation exceeds uint64")
        return value


def payload(op: Operation, action: Action) -> dict:
    wire = {"operation_id": op.operation_id, "baseline": baseline_payload(op.baseline), "artifact": asdict(op.artifact),
            "target_generation": op.target_generation, "expires_at": op.expires_at}
    if action == "confirm":
        if op.commit_deadline is None or not 0 < op.commit_deadline <= op.expires_at:
            raise Conflict("invalid_confirm_deadline")
        wire.update(prepared_fingerprint=op.prepared_fingerprint, commit_deadline=op.commit_deadline)
    return wire


def received(action: str, status: str, raw: dict, *, error_code: str = "") -> tuple[Action, Report]:
    accepted = {"prepare": {"prepared", "failed"}, "confirm": {"running", "failed", "rolled_back", "rollback_unknown"}}
    if status not in accepted.get(action, ()):
        raise Conflict("invalid_switch_receipt")
    # Go confirms the phase in envelope.Status, not in loosely typed payload.
    parsed = WireResult.model_validate(raw)
    fields = parsed.model_dump(mode="json")
    safe_failure = "replacement_commit_expired" if status == "failed" and error_code == "replacement_commit_expired" else None
    return ("prepare" if action == "prepare" else "confirm"), Report(status=status, failure_code=safe_failure, **fields)
