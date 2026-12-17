"""Mutable (operator) desired request for the pinned BlazeCore release."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.blazecore_control.domain.release import BLAZE_MAX_GENERATION, valid_blaze_image


class BlazeDesiredInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    action: Literal["deploy", "stop"]
    expected_generation: int = Field(strict=True, ge=0, le=BLAZE_MAX_GENERATION)
    image: str | None = Field(default=None, max_length=128)
    preserve_configuration: bool = Field(default=False, strict=True)

    @model_validator(mode="after")
    def check_action(self):
        if self.action == "deploy" and not valid_blaze_image(self.image):
            raise ValueError("BlazeCore deploy requires an immutable official repository digest")
        if self.action == "stop" and self.image is not None:
            raise ValueError("BlazeCore stop must not include an image")
        return self
