"""Operator profile editor request and checked native profile receipts."""

from typing import Annotated, Literal

from pydantic import UUID4, BaseModel, ConfigDict, Field, field_validator, model_validator

from app.blazecore_control.domain.release import BLAZE_MAX_GENERATION
from app.blazecore_profile.domain import PROFILE_ERRORS, valid_host

Port = Annotated[int, Field(strict=True, ge=1024, le=65535)]


class BlazeProfileInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_generation: int = Field(strict=True, ge=1, le=BLAZE_MAX_GENERATION)
    expected_revision: int = Field(strict=True, ge=0, le=BLAZE_MAX_GENERATION)
    host: str | None = Field(default=None, max_length=253)
    preset_id: UUID4 | None = None
    ports: dict[Literal["vless", "vmess", "trojan"], Port] = Field(default_factory=dict, max_length=3)

    @field_validator("host")
    @classmethod
    def dns_host(cls, value):
        if value is not None and not valid_host(value):
            raise ValueError("A lowercase DNS hostname is required")
        return value

    @model_validator(mode="after")
    def endpoint_shape(self):
        if self.ports:
            if self.host is None or self.preset_id is None or len(set(self.ports.values())) != len(self.ports):
                raise ValueError("Enabled endpoints require a TLS preset, hostname and distinct ports")
        elif self.host is not None or self.preset_id is not None:
            raise ValueError("Disabled profile must omit hostname and TLS preset")
        return self


class BlazeProfileResult(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revision: int = Field(ge=1, le=BLAZE_MAX_GENERATION)
    epoch: UUID4 | None = None
    native_generation: str | None = Field(default=None, pattern=r"^[1-9][0-9]{0,19}$")
    status: Literal["applied", "error"]
    error_code: str | None = None

    @model_validator(mode="after")
    def result_shape(self):
        if self.status == "applied":
            if self.error_code is not None or self.epoch is None or self.native_generation is None:
                raise ValueError("Incomplete BlazeCore apply receipt")
            if int(self.native_generation) > 2**64 - 1:
                raise ValueError("Native generation exceeds uint64")
        elif self.error_code not in PROFILE_ERRORS or self.epoch is not None or self.native_generation is not None:
            raise ValueError("Invalid BlazeCore failure receipt")
        return self
