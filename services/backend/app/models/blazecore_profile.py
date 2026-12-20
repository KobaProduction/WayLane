"""Checked native profile receipts."""

from typing import Literal

from pydantic import UUID4, BaseModel, ConfigDict, Field, model_validator

from app.blazecore_control.domain.release import BLAZE_MAX_GENERATION
from app.blazecore_profile.domain import PROFILE_ERRORS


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
