"""Closed protobuf payload: no URL, credentials, legacy desired, or profile override."""

from dataclasses import asdict

from pydantic import UUID4, BaseModel, ConfigDict, Field, field_validator

from ..domain import MAX_GENERATION, Action, Conflict, Operation, Report

KIND = "core_release_install"
RESULT = "core_release_install_result"


class WireResult(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation_id: UUID4
    prepared_fingerprint: str | None = Field(default=None, pattern=r"^[0-9a-f]{64}$")
    image: str | None = Field(default=None, max_length=128)
    prior_image: str | None = Field(default=None, max_length=128)
    version: str | None = Field(default=None, pattern=r"^[0-9]+\.[0-9]+\.[0-9]+$", max_length=32)
    applied_generation: int | None = Field(default=None, ge=1, le=MAX_GENERATION)

    @field_validator("applied_generation", mode="before")
    @classmethod
    def exact_wire_number(cls, value):
        if value is not None and type(value) not in (int, float):
            raise ValueError("An exact wire number is required")
        return value


def payload(op: Operation, action: Action) -> dict:
    wire = {"operation_id": op.operation_id, "target_generation": op.target_generation,
            "baseline": {"node_uuid": op.baseline.node_uuid, "generation": op.baseline.generation,
                         "image_version": op.baseline.image_version},
            "artifact": {"provider": op.artifact.provider, **asdict(op.artifact)}, "expires_at": op.expires_at}
    if action != "prepare":
        wire["prepared_fingerprint"] = op.prepared_fingerprint
    if action == "confirm":
        wire["commit_deadline"] = op.commit_deadline
    return wire


def received(action: str, status: str, raw: dict, error: str = "") -> tuple[Action, Report]:
    terminal = {"running", "failed", "rolled_back", "rollback_unknown"}
    accepted = {"prepare": {"prepared", "failed"}, "confirm": terminal, "observe": terminal}
    if status not in accepted.get(action, ()):
        raise Conflict("invalid_switch_receipt")
    fields = WireResult.model_validate(raw).model_dump(mode="json")
    code = "xray_release_not_started" if action == "observe" and error == "xray_release_not_started" else None
    return action, Report(status=status, error_code=code, **fields)
