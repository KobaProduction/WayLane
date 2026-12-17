"""Operator mutation and Agent lifecycle report DTOs."""

from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.node_lifecycle.domain import ERROR_CODES, PHASES
from app.node_oci_settings.domain.images import valid_pinned_image


class NodeOperationInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    action: Literal["update", "reconnect"]
    expected_generation: int = Field(ge=0)
    image: str | None = None

    @field_validator("image")
    @classmethod
    def official_immutable_image(cls, value: str | None) -> str | None:
        if value is not None and not valid_pinned_image(value):
            raise ValueError("Approved immutable WayLane Node digest required")
        return value


class NodeOperationReport(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation_id: UUID
    image: str | None = None
    previous_image: str | None = None
    status: Literal["queued", "running", "succeeded", "failed", "rolled_back"]
    phase: str = Field(min_length=1, max_length=32)
    progress: int = Field(ge=0, le=100)
    error_code: str | None = None

    @field_validator("image", "previous_image")
    @classmethod
    def known_images(cls, value: str | None) -> str | None:
        if value not in (None, "", "waylane-node-seed:bootstrap") and not valid_pinned_image(value):
            raise ValueError("Untrusted release image in Agent report")
        return value or None

    @field_validator("phase")
    @classmethod
    def known_phase(cls, value: str) -> str:
        if value not in PHASES:
            raise ValueError("Untrusted release phase")
        return value

    @field_validator("error_code")
    @classmethod
    def known_error(cls, value: str | None) -> str | None:
        if value and value not in ERROR_CODES:
            raise ValueError("Untrusted release error code")
        return value or None
